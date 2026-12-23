import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  Animated,
  AppState,
  AppStateStatus,
  BackHandler,
  Easing,
  Linking,
  StyleSheet,
  useColorScheme,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, WebViewMessageEvent, WebViewNavigation } from "react-native-webview";
import KeyboardAvoidingView from "./components/KeyboardAvoidingView";
import { useNotifications } from "./hooks/useNotifications";
import { CustomerlyCallbacks } from "./typings/callbacks";
import { CustomerlySettings, InternalCustomerlySettings } from "./typings/customerly-settings";
import { Message } from "./typings/message";
import { NotificationsModule } from "./typings/notifications";
import { SdkMethods } from "./typings/sdk-methods";
import { clearIdentity, isDifferentUser, isIdentified, mergeSettings } from "./utils/identity";
import { buildJsCall } from "./utils/js";
import { safelyParseNumber } from "./utils/number";
import { getInternalSettings } from "./utils/settings";
import { generateRandomString } from "./utils/string";
import { createHTML, EMPTY_SESSION_COOKIES_SCRIPT, isMessengerUrl, onlyInMessengerPage } from "./utils/webview";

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
};

const ANIMATION_DURATION = 350;
const BACKGROUND_RELOAD_TIMEOUT = 4 * 60 * 1000; // 4 minutes in milliseconds
const JS_INVOCATION_TIMEOUT = 10 * 1000; // 10 seconds
const CRASH_RELOAD_INTERVAL = 30 * 1000; // 30 seconds
const MAX_QUEUED_SCRIPTS = 100;
const WEBVIEW_KEY_LENGTH = 32;

type PendingInvocation = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

// Outside the component: a host app may log out and unmount the provider in the same tick.
let isSessionResetPending = false;

const Messenger = forwardRef<SdkMethods, MessengerProps>(
  (
    {
      colorScheme: colorSchemeProps,
      notificationsModule,
      notificationChannelId,
      notificationChannelName,
      ...settingsProps
    },
    ref,
  ) => {
    const defaultColorScheme = useColorScheme();
    const { height: screenHeight } = useWindowDimensions();

    const webViewRef = useRef<WebView>(null);
    const slideAnimationRef = useRef(new Animated.Value(0)).current;
    const appStateRef = useRef(AppState.currentState);
    const callbacksRef = useRef<CustomerlyCallbacks>({});
    const pendingInvocationsRef = useRef<Record<string, PendingInvocation>>({});

    const isPageReadyRef = useRef(false);
    const queuedScriptsRef = useRef<string[]>([]);
    const sessionRef = useRef(0);
    const isReloadNeededRef = useRef(false);
    const lastCrashReloadRef = useRef(0);

    const [settings, setSettings] = useState<InternalCustomerlySettings>(getInternalSettings(settingsProps));
    const settingsRef = useRef(settings);
    const [visible, setVisible] = useState(false);
    // Also the token that the page sends with every bridge message.
    const [webViewKey, setWebViewKey] = useState(() => generateRandomString(WEBVIEW_KEY_LENGTH));
    const webViewKeyRef = useRef(webViewKey);
    const [backgroundTimestamp, setBackgroundTimestamp] = useState<number | null>(null);
    const [html, setHtml] = useState<string>();

    const { sendNotificationForNewMessage, requestNotificationPermissionIfNeeded, cancelNotifications } =
      useNotifications({
        notificationsModule,
        notificationChannelId,
        notificationChannelName,
        settings,
      });

    const colorScheme = colorSchemeProps ?? defaultColorScheme;

    const applySettings = useCallback((newSettings: InternalCustomerlySettings) => {
      settingsRef.current = newSettings;
      setSettings(newSettings);
    }, []);

    const reloadPage = useCallback(() => {
      isPageReadyRef.current = false;
      isReloadNeededRef.current = false;
      // The old document holds the old settings, so it must not be the one the new WebView loads.
      setHtml(undefined);
      webViewKeyRef.current = generateRandomString(WEBVIEW_KEY_LENGTH);
      setWebViewKey(webViewKeyRef.current);
    }, []);

    // Generate the messenger HTML on mount and whenever the WebView is remounted
    // (e.g. after a long background). Settings updates go through
    // `customerly.update` instead, so they never trigger a full page reload.
    useEffect(() => {
      let cancelled = false;
      (async () => {
        const generatedHtml = await createHTML(settingsRef.current, {
          bridgeToken: webViewKey,
          resetSession: isSessionResetPending,
        });
        if (!cancelled) {
          setHtml(generatedHtml);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [webViewKey]);

    // The page drops the calls it gets before the messenger is up, so they wait here until then.
    const evaluateJavaScript = useCallback((script: string) => {
      if (isPageReadyRef.current && webViewRef.current) {
        webViewRef.current.injectJavaScript(onlyInMessengerPage(script));
        return;
      }

      if (queuedScriptsRef.current.length < MAX_QUEUED_SCRIPTS) {
        queuedScriptsRef.current = [...queuedScriptsRef.current, script];
      }
    }, []);

    const handlePageReady = useCallback(() => {
      isPageReadyRef.current = true;

      const scripts = queuedScriptsRef.current;
      queuedScriptsRef.current = [];
      scripts.forEach(evaluateJavaScript);
    }, [evaluateJavaScript]);

    const evaluateJavaScriptAsync = useCallback((script: string) => {
      return new Promise((resolve, reject) => {
        if (!webViewRef.current) {
          reject(new Error("WebView is not initialized"));
          return;
        }

        const invocationId = generateRandomString(10);

        const timer = setTimeout(() => {
          if (pendingInvocationsRef.current[invocationId]) {
            delete pendingInvocationsRef.current[invocationId];
            reject(new Error("Timed out waiting for the WebView response"));
          }
        }, JS_INVOCATION_TIMEOUT);

        pendingInvocationsRef.current[invocationId] = { resolve, reject, timer };

        const wrappedScript = `
          (async () => {
            try {
              const result = await (${script});
              _customerlyPost({
                type: 'jsInvocationResult',
                id: '${invocationId}',
                result
              });
            } catch (error) {
              _customerlyPost({
                type: 'jsInvocationResult',
                id: '${invocationId}',
                error: error.message
              });
            }
          })();
        `;

        webViewRef.current.injectJavaScript(onlyInMessengerPage(wrappedScript));
      });
    }, []);

    // Reject any in-flight async invocations when the WebView is torn down or
    // remounted, so their promises never hang forever.
    useEffect(() => {
      const pending = pendingInvocationsRef.current;
      return () => {
        Object.values(pending).forEach(({ reject, timer }) => {
          clearTimeout(timer);
          reject(new Error("WebView was reloaded before the response arrived"));
        });
        pendingInvocationsRef.current = {};
      };
    }, [webViewKey]);

    const handlePageLost = useCallback(() => {
      isPageReadyRef.current = false;

      const now = Date.now();
      const isCrashLoop = now - lastCrashReloadRef.current < CRASH_RELOAD_INTERVAL;

      if (appStateRef.current !== "active" || isCrashLoop) {
        isReloadNeededRef.current = true;
        return;
      }

      lastCrashReloadRef.current = now;
      reloadPage();
    }, [reloadPage]);

    const checkAndReloadIfNeeded = useCallback(() => {
      if (isReloadNeededRef.current) {
        setBackgroundTimestamp(null);
        reloadPage();
        return;
      }

      if (!backgroundTimestamp) {
        return;
      }

      const now = Date.now();
      const timeInBackground = now - backgroundTimestamp;

      if (timeInBackground > BACKGROUND_RELOAD_TIMEOUT) {
        reloadPage();
        setBackgroundTimestamp(null);
      }
    }, [backgroundTimestamp, reloadPage]);

    useEffect(() => {
      const handleAppStateChange = (nextAppState: AppStateStatus) => {
        const wasActive = appStateRef.current === "active";
        const isNowActive = nextAppState === "active";

        appStateRef.current = nextAppState;

        if (wasActive && !isNowActive) {
          // App is going to background
          setBackgroundTimestamp(Date.now());
        } else if (!wasActive && isNowActive) {
          // App is coming back to foreground
          checkAndReloadIfNeeded();
        }
      };

      const subscription = AppState.addEventListener("change", handleAppStateChange);

      return () => subscription?.remove();
    }, [checkAndReloadIfNeeded]);

    const show = useCallback(
      (withoutNavigation = false) => {
        if (isReloadNeededRef.current) {
          reloadPage();
        }

        evaluateJavaScript("customerly.open()");
        if (!withoutNavigation) {
          evaluateJavaScript(buildJsCall("_customerly_sdk.navigate", "/", true));
        }

        setVisible(true);

        Animated.timing(slideAnimationRef, {
          toValue: 1,
          duration: ANIMATION_DURATION,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();
      },
      [evaluateJavaScript, reloadPage, slideAnimationRef],
    );

    const hide = useCallback(() => {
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
    }, [slideAnimationRef]);

    const back = useCallback(() => evaluateJavaScript("_customerly_sdk.back()"), [evaluateJavaScript]);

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

    const startNewSession = useCallback(
      (newSettings: InternalCustomerlySettings) => {
        isSessionResetPending = true;
        sessionRef.current += 1;
        webViewRef.current?.injectJavaScript(onlyInMessengerPage(EMPTY_SESSION_COOKIES_SCRIPT));
        queuedScriptsRef.current = [];
        applySettings(newSettings);
        cancelNotifications();
        reloadPage();
      },
      [applySettings, cancelNotifications, reloadPage],
    );

    const update = useCallback(
      (newSettings: InternalCustomerlySettings) => {
        const mergedSettings = mergeSettings(settingsRef.current, newSettings);

        if (isDifferentUser(settingsRef.current, newSettings)) {
          startNewSession(mergedSettings);
          return;
        }

        applySettings(mergedSettings);
        evaluateJavaScript(buildJsCall("customerly.update", newSettings));
      },
      [applySettings, evaluateJavaScript, startNewSession],
    );

    const logout = useCallback(() => {
      startNewSession(clearIdentity(settingsRef.current));
      hide();

      try {
        callbacksRef.current.onChatClosed?.();
      } catch (error) {
        if (__DEV__) {
          console.warn("[Customerly] The onChatClosed handler threw during logout.", error);
        }
      }
    }, [hide, startNewSession]);

    const { appId, userId, email, emailHash, name, attributes, company } = settingsProps;
    const userPropsRef = useRef<CustomerlySettings>(settingsProps);
    userPropsRef.current = { appId, userId, email, emailHash, name, attributes, company };

    const identityProps = JSON.stringify([userId, email, emailHash]);
    const lastIdentityPropsRef = useRef(identityProps);

    useEffect(() => {
      if (lastIdentityPropsRef.current === identityProps) {
        return;
      }

      lastIdentityPropsRef.current = identityProps;
      const newSettings = getInternalSettings(userPropsRef.current);

      if (isIdentified(newSettings)) {
        update(newSettings);
      } else if (isIdentified(settingsRef.current)) {
        logout();
      }
    }, [identityProps, logout, update]);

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
            evaluateJavaScript(buildJsCall("customerly.showNewMessage", message));
          },
          sendNewMessage: (message: string) => {
            show();
            evaluateJavaScript(buildJsCall("customerly.sendNewMessage", message));
          },
          showBookMeeting: () => {
            show();
            evaluateJavaScript("customerly.showBookMeeting()");
          },
          navigateToConversation: (conversationId: number) =>
            evaluateJavaScript(buildJsCall("_customerly_sdk.navigateToConversation", conversationId)),
          showArticle: (collectionSlugOrArticleId: string | number, articleSlug?: string) => {
            show();
            evaluateJavaScript(buildJsCall("customerly.showArticle", collectionSlugOrArticleId, articleSlug));
          },
          event: (name: string) => evaluateJavaScript(buildJsCall("customerly.event", name)),
          attribute: (name: string, value: unknown) =>
            evaluateJavaScript(buildJsCall("customerly.attribute", name, value)),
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

    const handleMessage = useCallback(
      async (event: WebViewMessageEvent) => {
        let message;

        try {
          message = JSON.parse(event.nativeEvent.data);
        } catch {
          // The page posts messages the SDK does not own, so non-JSON is expected, not an error.
          return;
        }

        // Sent by an embedded frame, or by a page that has already been replaced.
        if (message?.token !== webViewKeyRef.current) {
          return;
        }

        try {
          switch (message?.type) {
            case "jsInvocationResult": {
              const pending = pendingInvocationsRef.current[message.id];
              if (pending) {
                clearTimeout(pending.timer);
                delete pendingInvocationsRef.current[message.id];

                if (message.error) {
                  pending.reject(new Error(message.error));
                } else {
                  pending.resolve(message.result);
                }
              }
              break;
            }
            case "sessionReset": {
              isSessionResetPending = false;
              break;
            }
            case "onChatClosed": {
              hide();
              callbacksRef.current.onChatClosed?.();
              break;
            }
            case "onChatOpened": {
              callbacksRef.current.onChatOpened?.();
              break;
            }
            case "onHelpCenterArticleOpened": {
              if (message.data) {
                callbacksRef.current.onHelpCenterArticleOpened?.(message.data);
              }
              break;
            }
            case "onLeadGenerated": {
              if (message.data?.email) {
                callbacksRef.current.onLeadGenerated?.(message.data.email);
              }
              break;
            }
            case "onMessageRead": {
              if (message.data) {
                const { conversationId, conversationMessageId } = message.data;
                callbacksRef.current.onMessageRead?.(conversationId, conversationMessageId);
              }
              break;
            }
            case "onMessengerInitialized": {
              handlePageReady();
              callbacksRef.current.onMessengerInitialized?.();
              break;
            }
            case "onMessengerLoadFailed": {
              // The first ping failed, but the messenger is up: an update() with a valid identity can recover it.
              handlePageReady();
              callbacksRef.current.onMessengerLoadFailed?.(message.data ?? {});
              break;
            }
            case "onNewConversation": {
              if (message.data) {
                const { message: msg, attachments = [] } = message.data;
                callbacksRef.current.onNewConversation?.(msg, attachments);
              }
              break;
            }
            case "onNewMessageReceived": {
              if (message.data) {
                const newMessage = message.data as Message;
                const session = sessionRef.current;

                // A rejected notification must not swallow the host app's callback.
                try {
                  await sendNotificationForNewMessage(newMessage);
                } catch (error) {
                  if (__DEV__) {
                    console.warn("[Customerly] Could not post a notification for an incoming message.", error);
                  }
                }

                if (session === sessionRef.current) {
                  callbacksRef.current.onNewMessageReceived?.(newMessage);
                }
              }
              break;
            }
            case "onNewConversationReceived": {
              if (message.data?.conversationId) {
                callbacksRef.current.onNewConversationReceived?.(message.data.conversationId);
              }
              break;
            }
            case "onProfilingQuestionAnswered": {
              if (message.data) {
                const { attribute, value } = message.data;
                callbacksRef.current.onProfilingQuestionAnswered?.(attribute, value);
              }
              break;
            }
            case "onProfilingQuestionAsked": {
              if (message.data?.attribute) {
                callbacksRef.current.onProfilingQuestionAsked?.(message.data.attribute);
              }
              break;
            }
            case "onRealtimeVideoAnswered": {
              if (message.data) {
                callbacksRef.current.onRealtimeVideoAnswered?.(message.data);
              }
              break;
            }
            case "onRealtimeVideoCanceled": {
              callbacksRef.current.onRealtimeVideoCanceled?.();
              break;
            }
            case "onRealtimeVideoReceived": {
              show();
              if (message.data) {
                callbacksRef.current.onRealtimeVideoReceived?.(message.data);
              }
              break;
            }
            case "onRealtimeVideoRejected": {
              callbacksRef.current.onRealtimeVideoRejected?.();
              break;
            }
            case "onSurveyAnswered": {
              callbacksRef.current.onSurveyAnswered?.();
              break;
            }
            case "onSurveyPresented": {
              show(true);
              if (message.data) {
                callbacksRef.current.onSurveyPresented?.(message.data);
              }
              break;
            }
            case "onSurveyRejected": {
              callbacksRef.current.onSurveyRejected?.();
              break;
            }
          }
        } catch (error) {
          // A throwing host-app callback must not tear down the bridge, but dropping it silently
          // makes the callback look like it never fired.
          if (__DEV__) {
            console.warn(`[Customerly] A handler threw while dispatching "${message?.type}".`, error);
          }
        }
      },
      [handlePageReady, hide, sendNotificationForNewMessage, show],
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

    const handleShouldStartLoadWithRequest = useCallback((event: WebViewNavigation) => {
      if (isMessengerUrl(event.url)) {
        return true;
      }

      Linking.openURL(event.url).catch((error) => {
        if (__DEV__) {
          console.warn(`[Customerly] Could not open "${event.url}".`, error);
        }
      });
      return false;
    }, []);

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
                javaScriptEnabled
                incognito={false}
                mediaPlaybackRequiresUserAction={false}
                originWhitelist={["*"]}
                onMessage={handleMessage}
                onNavigationStateChange={handleNavigationStateChange}
                onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
                ref={webViewRef}
                // The document is pinned in `createHTML`, so the outer scroll view has nothing to
                // scroll and only adds ways to displace the page. Content scrolls web-side.
                scrollEnabled={false}
                sharedCookiesEnabled={true}
                source={{ uri: "https://customerly.io/", baseUrl: "https://customerly.io/", html }}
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
