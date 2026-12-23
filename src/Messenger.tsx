import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Animated, BackHandler, Easing, StyleSheet, useColorScheme, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, WebViewMessageEvent, WebViewNavigation } from "react-native-webview";
import KeyboardAvoidingView from "./components/KeyboardAvoidingView";
import { useMessengerSession } from "./hooks/useMessengerSession";
import { useNotifications } from "./hooks/useNotifications";
import { useWebViewBridge } from "./hooks/useWebViewBridge";
import { CustomerlyCallbacks } from "./typings/callbacks";
import { CustomerlySettings, InternalCustomerlySettings } from "./typings/customerly-settings";
import { Message } from "./typings/message";
import { NotificationsModule } from "./typings/notifications";
import { SdkMethods } from "./typings/sdk-methods";
import { buildJsCall } from "./utils/js";
import { handleNavigationRequest, handleNewWindow, LinkPressHandler, NavigationRequest } from "./utils/links";
import { dispatchBridgeMessage, parseBridgeMessage } from "./utils/messages";
import { safelyParseNumber } from "./utils/number";
import { claimSession, confirmSessionReset } from "./utils/session";
import { getInternalSettings } from "./utils/settings";
import { isMessengerUrl, MESSENGER_URL } from "./utils/url";

export type MessengerProps = CustomerlySettings & {
  colorScheme?: "light" | "dark";
  /**
   * The default export of a notifee-compatible notification module, used to
   * post a local notification for every incoming message.
   *
   * Install `react-native-notify-kit` (New Architecture) or the archived
   * `@notifee/react-native` (legacy architecture) in your app and pass it in.
   * Leave it out to disable the SDK's notifications entirely — do that if your
   * app already handles push on its own.
   *
   * Pass a **stable reference** — a module import or a module-level constant,
   * not an object literal created during render. The value is a dependency of
   * the SDK's notification effects, so a new identity on every render
   * re-subscribes the foreground listener and re-reads the initial notification.
   */
  notificationsModule?: NotificationsModule;
  /**
   * The ID of the notification channel to use for notifications. Android only,
   * and only used when `notificationsModule` is set.
   * @default "customerly-notification-channel"
   */
  notificationChannelId?: string;
  /**
   * The name of the notification channel to use for notifications. Android only,
   * and only used when `notificationsModule` is set.
   * @default "Customerly Notification Channel"
   */
  notificationChannelName?: string;
  /**
   * Called with a link of the messenger before it opens outside your app. Return `true` if your app
   * handled it: use it for links into your own app, which iOS would open in the browser.
   *
   * On Android it can also be called for a link that an embedded page opens on its own.
   */
  onLinkPress?: LinkPressHandler;
};

const ANIMATION_DURATION = 350;

const Messenger = forwardRef<SdkMethods, MessengerProps>(
  (
    {
      colorScheme: colorSchemeProps,
      notificationsModule,
      notificationChannelId,
      notificationChannelName,
      onLinkPress,
      ...settingsProps
    },
    ref,
  ) => {
    const defaultColorScheme = useColorScheme();
    const { height: screenHeight } = useWindowDimensions();

    const slideAnimationRef = useRef(new Animated.Value(0)).current;
    const callbacksRef = useRef<CustomerlyCallbacks>({});
    const settingsRef = useRef<InternalCustomerlySettings>(getInternalSettings(settingsProps));

    const [visible, setVisible] = useState(false);
    const visibleRef = useRef(false);

    const { sendNotificationForNewMessage, requestNotificationPermissionIfNeeded, cancelNotifications } =
      useNotifications({
        notificationsModule,
        notificationChannelId,
        notificationChannelName,
        settingsRef,
      });

    const colorScheme = colorSchemeProps ?? defaultColorScheme;

    // Before the bridge, which reads the outcome when it builds the first page.
    useEffect(() => {
      if (claimSession(settingsRef.current)) {
        cancelNotifications();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const bridge = useWebViewBridge(settingsRef);
    const {
      webViewRef,
      webViewKey,
      html,
      isPageReady,
      isCurrentPage,
      evaluateJavaScript,
      evaluateJavaScriptAsync,
      dropQueuedNavigation,
      reloadPage,
      reloadIfNeeded,
      requireReload,
      handlePageReady,
      handleInvocationResult,
      handlePageLost,
    } = bridge;

    const show = useCallback(
      (withoutNavigation = false) => {
        reloadIfNeeded();

        if (!withoutNavigation && !isPageReady()) {
          // A new page starts from the home, unless it has a survey to present.
          dropQueuedNavigation();
        }

        evaluateJavaScript("customerly.open()", "navigation");
        if (!withoutNavigation && isPageReady()) {
          evaluateJavaScript(buildJsCall("_customerly_sdk.navigate", "/", true), "navigation");
        }

        visibleRef.current = true;
        setVisible(true);

        Animated.timing(slideAnimationRef, {
          toValue: 1,
          duration: ANIMATION_DURATION,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();
      },
      [dropQueuedNavigation, evaluateJavaScript, isPageReady, reloadIfNeeded, slideAnimationRef],
    );

    const hide = useCallback(() => {
      visibleRef.current = false;
      dropQueuedNavigation();

      Animated.timing(slideAnimationRef, {
        toValue: 0,
        duration: ANIMATION_DURATION,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        // Interrupted by show(): the messenger must stay visible.
        if (finished) {
          setVisible(false);
        }
      });
    }, [dropQueuedNavigation, slideAnimationRef]);

    // For when the page cannot close the chat itself, which would call `onChatClosed`.
    const closeChat = useCallback(() => {
      if (!visibleRef.current) {
        return;
      }

      hide();

      try {
        callbacksRef.current.onChatClosed?.();
      } catch (error) {
        if (__DEV__) {
          console.warn("[Customerly] The onChatClosed handler threw.", error);
        }
      }
    }, [hide]);

    const back = useCallback(() => {
      if (isPageReady()) {
        evaluateJavaScript("_customerly_sdk.back()");
      } else {
        closeChat();
      }
    }, [closeChat, evaluateJavaScript, isPageReady]);

    const { sessionRef, update, logout } = useMessengerSession({
      settingsProps,
      settingsRef,
      bridge,
      cancelNotifications,
      closeChat,
    });

    const registerCallback = useCallback(
      <T extends keyof CustomerlyCallbacks>(name: T, callback: CustomerlyCallbacks[T]) => {
        callbacksRef.current[name] = callback;
      },
      [],
    );

    const removeCallback = useCallback((name: keyof CustomerlyCallbacks) => {
      delete callbacksRef.current[name];
    }, []);

    const removeAllCallbacks = useCallback(() => {
      callbacksRef.current = {};
    }, []);

    useImperativeHandle(
      ref,
      () =>
        ({
          update: (newSettings: CustomerlySettings) => update(getInternalSettings(newSettings)),
          // Force a fresh messenger session by remounting the WebView. The HTML
          // is regenerated from the current settings, so the user stays logged in.
          reset: reloadPage,
          show,
          hide,
          back,
          logout,
          registerLead: (email: string, attributes?: Record<string, unknown>) =>
            evaluateJavaScript(buildJsCall("customerly.registerLead", email, attributes)),
          showNewMessage: (message: string) => {
            show();
            evaluateJavaScript(buildJsCall("customerly.showNewMessage", message), "navigation");
          },
          sendNewMessage: (message: string) => {
            show();
            evaluateJavaScript(buildJsCall("customerly.sendNewMessage", message), "message");
          },
          showBookMeeting: () => {
            show();
            evaluateJavaScript("customerly.showBookMeeting()", "navigation");
          },
          navigateToConversation: (conversationId: number) =>
            evaluateJavaScript(buildJsCall("_customerly_sdk.navigateToConversation", conversationId), "navigation"),
          showArticle: (collectionSlugOrArticleId: string | number, articleSlug?: string) => {
            show();
            evaluateJavaScript(
              buildJsCall("customerly.showArticle", collectionSlugOrArticleId, articleSlug),
              "navigation",
            );
          },
          event: (name: string) => evaluateJavaScript(buildJsCall("customerly.event", name), "tracking"),
          attribute: (name: string, value: unknown) =>
            evaluateJavaScript(buildJsCall("customerly.attribute", name, value), "tracking"),
          getUnreadConversationsCount: async () =>
            safelyParseNumber(await evaluateJavaScriptAsync("customerly.unreadConversationsCount")),
          getUnreadMessagesCount: async () =>
            safelyParseNumber(await evaluateJavaScriptAsync("customerly.unreadMessagesCount")),
          requestNotificationPermissionIfNeeded,
          setOnChatClosed: (callback: CustomerlyCallbacks["onChatClosed"]) =>
            registerCallback("onChatClosed", callback),
          setOnChatOpened: (callback: CustomerlyCallbacks["onChatOpened"]) =>
            registerCallback("onChatOpened", callback),
          setOnHelpCenterArticleOpened: (callback: CustomerlyCallbacks["onHelpCenterArticleOpened"]) =>
            registerCallback("onHelpCenterArticleOpened", callback),
          setOnLeadGenerated: (callback: CustomerlyCallbacks["onLeadGenerated"]) =>
            registerCallback("onLeadGenerated", callback),
          setOnMessageRead: (callback: CustomerlyCallbacks["onMessageRead"]) =>
            registerCallback("onMessageRead", callback),
          setOnMessengerInitialized: (callback: CustomerlyCallbacks["onMessengerInitialized"]) =>
            registerCallback("onMessengerInitialized", callback),
          setOnMessengerLoadFailed: (callback: CustomerlyCallbacks["onMessengerLoadFailed"]) =>
            registerCallback("onMessengerLoadFailed", callback),
          setOnNewConversation: (callback: CustomerlyCallbacks["onNewConversation"]) =>
            registerCallback("onNewConversation", callback),
          setOnNewMessageReceived: (callback: CustomerlyCallbacks["onNewMessageReceived"]) =>
            registerCallback("onNewMessageReceived", callback),
          setOnNewConversationReceived: (callback: CustomerlyCallbacks["onNewConversationReceived"]) =>
            registerCallback("onNewConversationReceived", callback),
          setOnProfilingQuestionAnswered: (callback: CustomerlyCallbacks["onProfilingQuestionAnswered"]) =>
            registerCallback("onProfilingQuestionAnswered", callback),
          setOnProfilingQuestionAsked: (callback: CustomerlyCallbacks["onProfilingQuestionAsked"]) =>
            registerCallback("onProfilingQuestionAsked", callback),
          setOnRealtimeVideoAnswered: (callback: CustomerlyCallbacks["onRealtimeVideoAnswered"]) =>
            registerCallback("onRealtimeVideoAnswered", callback),
          setOnRealtimeVideoCanceled: (callback: CustomerlyCallbacks["onRealtimeVideoCanceled"]) =>
            registerCallback("onRealtimeVideoCanceled", callback),
          setOnRealtimeVideoReceived: (callback: CustomerlyCallbacks["onRealtimeVideoReceived"]) =>
            registerCallback("onRealtimeVideoReceived", callback),
          setOnRealtimeVideoRejected: (callback: CustomerlyCallbacks["onRealtimeVideoRejected"]) =>
            registerCallback("onRealtimeVideoRejected", callback),
          setOnSurveyAnswered: (callback: CustomerlyCallbacks["onSurveyAnswered"]) =>
            registerCallback("onSurveyAnswered", callback),
          setOnSurveyPresented: (callback: CustomerlyCallbacks["onSurveyPresented"]) =>
            registerCallback("onSurveyPresented", callback),
          setOnSurveyRejected: (callback: CustomerlyCallbacks["onSurveyRejected"]) =>
            registerCallback("onSurveyRejected", callback),
          removeOnChatClosed: () => removeCallback("onChatClosed"),
          removeOnChatOpened: () => removeCallback("onChatOpened"),
          removeOnHelpCenterArticleOpened: () => removeCallback("onHelpCenterArticleOpened"),
          removeOnLeadGenerated: () => removeCallback("onLeadGenerated"),
          removeOnMessageRead: () => removeCallback("onMessageRead"),
          removeOnMessengerInitialized: () => removeCallback("onMessengerInitialized"),
          removeOnMessengerLoadFailed: () => removeCallback("onMessengerLoadFailed"),
          removeOnNewConversation: () => removeCallback("onNewConversation"),
          removeOnNewMessageReceived: () => removeCallback("onNewMessageReceived"),
          removeOnNewConversationReceived: () => removeCallback("onNewConversationReceived"),
          removeOnProfilingQuestionAnswered: () => removeCallback("onProfilingQuestionAnswered"),
          removeOnProfilingQuestionAsked: () => removeCallback("onProfilingQuestionAsked"),
          removeOnRealtimeVideoAnswered: () => removeCallback("onRealtimeVideoAnswered"),
          removeOnRealtimeVideoCanceled: () => removeCallback("onRealtimeVideoCanceled"),
          removeOnRealtimeVideoReceived: () => removeCallback("onRealtimeVideoReceived"),
          removeOnRealtimeVideoRejected: () => removeCallback("onRealtimeVideoRejected"),
          removeOnSurveyAnswered: () => removeCallback("onSurveyAnswered"),
          removeOnSurveyPresented: () => removeCallback("onSurveyPresented"),
          removeOnSurveyRejected: () => removeCallback("onSurveyRejected"),
          removeAllCallbacks,
        }) as SdkMethods,
      [
        back,
        evaluateJavaScript,
        evaluateJavaScriptAsync,
        hide,
        logout,
        registerCallback,
        reloadPage,
        removeAllCallbacks,
        removeCallback,
        requestNotificationPermissionIfNeeded,
        show,
        update,
      ],
    );

    useEffect(() => {
      const backHandler = BackHandler.addEventListener("hardwareBackPress", () => {
        if (visible) {
          back();
          return true;
        }

        return false;
      });

      return () => backHandler.remove();
    }, [back, visible]);

    const handleNewMessage = useCallback(
      async (message: Message) => {
        const session = sessionRef.current;

        // A rejected notification must not swallow the host app's callback.
        try {
          await sendNotificationForNewMessage(message);
        } catch (error) {
          if (__DEV__) {
            console.warn("[Customerly] Could not post a notification for an incoming message.", error);
          }
        }

        if (session === sessionRef.current) {
          callbacksRef.current.onNewMessageReceived?.(message);
        }
      },
      [sendNotificationForNewMessage, sessionRef],
    );

    const handleMessage = useCallback(
      async (event: WebViewMessageEvent) => {
        const message = parseBridgeMessage(event.nativeEvent.data, webViewKey);

        // The page may have been replaced already.
        if (!message || !isCurrentPage()) {
          return;
        }

        try {
          await dispatchBridgeMessage(message, {
            callbacks: callbacksRef.current,
            show,
            hide,
            onInvocationResult: handleInvocationResult,
            onSessionReset: confirmSessionReset,
            onPageReady: handlePageReady,
            onPageFailed: requireReload,
            onNewMessage: handleNewMessage,
          });
        } catch (error) {
          // A throwing host-app callback must not tear down the bridge, but dropping it silently
          // makes the callback look like it never fired.
          if (__DEV__) {
            console.warn(`[Customerly] A handler threw while dispatching "${message.type}".`, error);
          }
        }
      },
      [handleInvocationResult, handleNewMessage, handlePageReady, hide, isCurrentPage, requireReload, show, webViewKey],
    );

    // Android lets a navigation through when the JS thread takes too long to refuse it.
    const handleNavigationStateChange = useCallback(
      ({ url }: WebViewNavigation) => {
        if (url && !isMessengerUrl(url)) {
          handlePageLost();
        }
      },
      [handlePageLost],
    );

    const handleShouldStartLoadWithRequest = useCallback(
      (request: NavigationRequest) => handleNavigationRequest(request, onLinkPress),
      [onLinkPress],
    );

    const handleOpenWindow = useCallback(
      ({ nativeEvent }: { nativeEvent: { targetUrl: string } }) => handleNewWindow(nativeEvent.targetUrl, onLinkPress),
      [onLinkPress],
    );

    return (
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          visible ? styles.visible : styles.hidden,
          {
            transform: [
              {
                translateY: slideAnimationRef.interpolate({
                  inputRange: [0, 1],
                  outputRange: [screenHeight, 0],
                }),
              },
            ],
          },
        ]}
      >
        <SafeAreaView style={[styles.container, { backgroundColor: colorScheme === "dark" ? "#000000" : "#FFFFFF" }]}>
          <KeyboardAvoidingView>
            {html ? (
              <WebView
                key={webViewKey}
                allowFileAccess
                domStorageEnabled
                // On by default on Android, where embedded pages would inherit the host app's location permission.
                geolocationEnabled={false}
                javaScriptEnabled
                incognito={false}
                mediaPlaybackRequiresUserAction={false}
                originWhitelist={["*"]}
                onMessage={handleMessage}
                onNavigationStateChange={handleNavigationStateChange}
                // Without it, Android hands links that open a new window to the OS, whatever their scheme.
                onOpenWindow={handleOpenWindow}
                onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
                ref={webViewRef}
                // The document is pinned in `createHTML`, so the outer scroll view has nothing to
                // scroll and only adds ways to displace the page. Content scrolls web-side.
                scrollEnabled={false}
                sharedCookiesEnabled={true}
                source={{ uri: MESSENGER_URL, baseUrl: MESSENGER_URL, html }}
                thirdPartyCookiesEnabled={true}
                onContentProcessDidTerminate={handlePageLost}
                onRenderProcessGone={handlePageLost}
              />
            ) : null}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Animated.View>
    );
  },
);

Messenger.displayName = "Messenger";

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  visible: {
    opacity: 1,
    pointerEvents: "auto",
  },
  hidden: {
    opacity: 0,
    pointerEvents: "none",
  },
});

export default Messenger;
