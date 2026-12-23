jest.mock("react-native", () => ({
  Animated: {
    Value: class {
      interpolate = () => 0;
    },
    View: "AnimatedView",
    timing: () => ({ start: (callback?: (result: { finished: boolean }) => void) => callback?.({ finished: true }) }),
  },
  AppState: {
    currentState: "active",
    addEventListener: (_: string, listener: (state: string) => void) => {
      mockAppStateListeners.current = listener;
      return { remove: () => {} };
    },
  },
  BackHandler: {
    addEventListener: (_: string, listener: () => boolean) => {
      mockBackListeners.current = listener;
      return { remove: () => {} };
    },
  },
  Easing: { out: () => undefined, cubic: undefined },
  Linking: { openURL: jest.fn() },
  Platform: { OS: "ios" },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  useColorScheme: () => "light",
  useWindowDimensions: () => ({ height: 800 }),
}));
jest.mock("react-native-device-info", () => ({
  __esModule: true,
  default: {
    getApplicationName: () => "MyApp",
    getVersion: () => "1.0.0",
    getManufacturer: () => mockManufacturer.current,
    getModel: () => "iPhone",
    getSystemVersion: () => "17.4",
  },
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("../components/KeyboardAvoidingView", () => ({ __esModule: true, default: "KeyboardAvoidingView" }));
jest.mock("react-native-webview", () => {
  const { createElement, forwardRef, useImperativeHandle } = jest.requireActual("react");
  return {
    WebView: forwardRef((props: { source: { html: string } }, ref: unknown) => {
      mockLoadedHtml.push(props.source.html);
      useImperativeHandle(ref, () => ({ injectJavaScript: mockInjectJavaScript }));
      return createElement("MockWebView", props);
    }),
  };
});

import { createElement, createRef } from "react";
import { Linking } from "react-native";
import { act, create, ReactTestRenderer, TestRendererOptions } from "react-test-renderer";
import { Customerly } from "../Customerly";
import Messenger, { MessengerProps } from "../Messenger";
import { NotificationsModule } from "../typings/notifications";
import { SdkMethods } from "../typings/sdk-methods";

const mockInjectJavaScript = jest.fn();
const mockLoadedHtml: string[] = [];
const mockManufacturer = { current: Promise.resolve("Apple") };
const mockBackListeners: { current?: () => boolean } = {};
const mockAppStateListeners: { current?: (state: string) => void } = {};

Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true });

const notifications = (overrides: Partial<NotificationsModule> = {}): NotificationsModule => ({
  requestPermission: async () => ({ authorizationStatus: 1 }),
  createChannel: async ({ id }) => id,
  displayNotification: async () => "id",
  onForegroundEvent: () => () => {},
  getInitialNotification: async () => null,
  ...overrides,
});

const RESET_MARKER = '"sessionReset"';
const userA: MessengerProps = { appId: "APP", userId: "A", email: "a@example.com", emailHash: "hash-a", name: "Alice" };

describe("Messenger session", () => {
  let renderer: ReactTestRenderer;
  let ref: ReturnType<typeof createRef<SdkMethods>>;

  const render = async (props: MessengerProps) => {
    ref = createRef<SdkMethods>();
    await act(async () => {
      renderer = create(createElement(Messenger, { ...props, ref }), {
        unstable_isConcurrent: true,
      } as unknown as TestRendererOptions);
    });
  };
  const rerender = (props: MessengerProps) =>
    act(async () => renderer.update(createElement(Messenger, { ...props, ref })));
  const webView = () => renderer.root.findByType("MockWebView" as never);
  const html = (): string => webView().props.source.html;
  const token = (): string => html().match(/token: "(\w+)"/)![1];
  const postRaw = (message: object) =>
    act(async () => void webView().props.onMessage({ nativeEvent: { data: JSON.stringify(message) } }));
  // Not awaited: the handler may be waiting for the notification module.
  const post = (type: string, data?: unknown) => postRaw({ type, data, token: token() });
  const injected = (text: string): string[] =>
    mockInjectJavaScript.mock.calls.flat().filter((script: string) => script.includes(text));
  const isVisible = (): boolean =>
    renderer.root.findByType("AnimatedView" as never).props.style.some(({ opacity }: { opacity?: number }) => opacity);
  const run = (action: (sdk: SdkMethods) => void) => act(async () => action(ref.current!));

  beforeEach(() => {
    jest.useFakeTimers();
    mockInjectJavaScript.mockClear();
    mockLoadedHtml.length = 0;
  });

  afterEach(async () => {
    await post("sessionReset");
    await act(async () => renderer.unmount());
    jest.useRealTimers();
  });

  it("logs out by loading a page without the identity that ends the stored session first", async () => {
    await render(userA);
    await post("onMessengerInitialized");
    expect(html()).toContain("hash-a");
    expect(html()).not.toContain(RESET_MARKER);

    await run((sdk) => sdk.logout());

    expect(html()).not.toMatch(/hash-a|a@example\.com|Alice/);
    expect(html().indexOf(RESET_MARKER)).toBeLessThan(html().indexOf("customerly.load("));
    expect(html()).toContain(RESET_MARKER);
  });

  it("keeps asking for the session reset until the page confirms it", async () => {
    await render(userA);
    await run((sdk) => sdk.logout());
    await run((sdk) => sdk.reset());
    expect(html()).toContain(RESET_MARKER);

    await post("sessionReset");
    await run((sdk) => sdk.reset());
    expect(html()).not.toContain(RESET_MARKER);
  });

  it("notifies the host app only of the logout that closes an open chat", async () => {
    await render(userA);
    const onChatClosed = jest.fn();
    await run((sdk) => {
      sdk.setOnChatClosed(onChatClosed);
      sdk.logout();
    });
    expect(onChatClosed).not.toHaveBeenCalled();

    await run((sdk) => {
      sdk.show();
      sdk.logout();
    });
    expect(onChatClosed).toHaveBeenCalledTimes(1);
    expect(isVisible()).toBe(false);
  });

  it("does not run a call of the previous user in the page of the next one", async () => {
    await render(userA);
    await run((sdk) => {
      sdk.event("from-a");
      sdk.logout();
      sdk.event("from-anonymous");
    });
    expect(injected("from-")).toEqual([]);

    await post("onMessengerInitialized");
    expect(injected("from-")).toEqual([expect.stringContaining("from-anonymous")]);
  });

  it("waits for the new page before running a call made after the logout", async () => {
    await render(userA);
    await post("onMessengerInitialized");
    await run((sdk) => {
      sdk.logout();
      sdk.event("later");
    });
    expect(injected("later")).toEqual([]);

    await post("onMessengerInitialized");
    expect(injected("later")).toHaveLength(1);
  });

  it("completes the logout when the host app's callback throws", async () => {
    await render(userA);
    await run((sdk) => {
      sdk.setOnChatClosed(() => {
        throw new Error("host app error");
      });
      sdk.show();
      expect(() => sdk.logout()).not.toThrow();
    });

    expect(html()).toContain(RESET_MARKER);
  });

  it("does not bring the old identity back after a long background", async () => {
    await render(userA);
    await run((sdk) => sdk.logout());
    await post("sessionReset");

    await act(async () => mockAppStateListeners.current?.("background"));
    jest.advanceTimersByTime(5 * 60 * 1000);
    const previousHtml = webView();
    await act(async () => mockAppStateListeners.current?.("active"));

    expect(webView()).not.toBe(previousHtml);
    expect(html()).not.toContain("hash-a");
  });

  it("ends the session when the provider unmounts right after the logout", async () => {
    await render(userA);
    await act(async () => {
      ref.current!.logout();
      renderer.unmount();
    });
    expect(mockInjectJavaScript).toHaveBeenCalledWith(expect.stringContaining("_customerlyEndSession"));

    await render({ appId: "APP" });
    expect(html()).toContain(RESET_MARKER);
  });

  it("ignores the messages of a page that was replaced", async () => {
    await render(userA);
    const { onMessage } = webView().props;
    const oldToken = token();
    await run((sdk) => sdk.logout());
    await act(async () =>
      onMessage({ nativeEvent: { data: JSON.stringify({ type: "sessionReset", token: oldToken }) } }),
    );
    await run((sdk) => sdk.reset());

    expect(html()).toContain(RESET_MARKER);
  });

  it.each([undefined, "guess"])("ignores a message from an embedded frame (token %p)", async (forgedToken) => {
    await render(userA);
    const onLeadGenerated = jest.fn();
    await run((sdk) => sdk.setOnLeadGenerated(onLeadGenerated));
    const data = JSON.stringify({ type: "onLeadGenerated", data: { email: "x@example.com" }, token: forgedToken });
    await act(async () => webView().props.onMessage({ nativeEvent: { data } }));
    expect(onLeadGenerated).not.toHaveBeenCalled();

    await post("onLeadGenerated", { email: "x@example.com" });
    expect(onLeadGenerated).toHaveBeenCalledWith("x@example.com");
  });

  it("goes back to the messenger when another page takes over the WebView", async () => {
    await render(userA);
    const oldToken = token();
    for (const url of ["https://customerly.io/", "about:blank"]) {
      await act(async () => webView().props.onNavigationStateChange({ url }));
      expect(token()).toBe(oldToken);
    }

    await act(async () => webView().props.onNavigationStateChange({ url: "https://example.com/" }));
    expect(token()).not.toBe(oldToken);
  });

  it("counts one takeover once, however many events it reports", async () => {
    await render(userA);
    const { onNavigationStateChange } = webView().props;
    await act(async () => onNavigationStateChange({ url: "https://example.com/" }));
    const rebuilt = token();
    await act(async () => onNavigationStateChange({ url: "https://example.com/" }));
    await post("onMessengerInitialized");
    await run((sdk) => {
      sdk.navigateToConversation(7);
      sdk.show(true);
    });

    expect(token()).toBe(rebuilt);
    expect(injected("navigateToConversation")).toHaveLength(1);
  });

  it("leaves a page that took over again within 30 seconds, and can be closed meanwhile", async () => {
    await render(userA);
    await run((sdk) => sdk.show());
    await act(async () => webView().props.onNavigationStateChange({ url: "https://example.com/" }));
    const second = token();
    await act(async () => webView().props.onNavigationStateChange({ url: "https://example.com/" }));
    expect(token()).toBe(second);

    await act(async () => void mockBackListeners.current?.());
    expect(isVisible()).toBe(false);

    await act(async () => jest.advanceTimersByTime(30_000));
    expect(token()).not.toBe(second);
  });

  it("runs calls only in the messenger page", async () => {
    await render(userA);
    await post("onMessengerInitialized");
    await run((sdk) => {
      sdk.event("guarded");
      sdk.getUnreadMessagesCount().catch(() => {});
      sdk.logout();
    });
    const scripts = mockInjectJavaScript.mock.calls.flat();
    expect(scripts).toHaveLength(3);

    const window = { location: { origin: "https://example.com" } };
    const customerlyPost = jest.fn();
    for (const script of scripts) {
      // A call that is not guarded throws, because `customerly` does not exist here, or posts that error.
      expect(() => new Function("window", "_customerlyPost", script)(window, customerlyPost)).not.toThrow();
      expect(script).not.toContain(token());
    }
    await act(async () => {});
    expect(customerlyPost).not.toHaveBeenCalled();
  });

  it("does not hand a message of the previous user to the host app after the logout", async () => {
    let grantPermission = () => {};
    const permission = new Promise<{ authorizationStatus: number }>((resolve) => {
      grantPermission = () => resolve({ authorizationStatus: 1 });
    });
    const displayNotification = jest.fn(async () => "id");
    const onNewMessageReceived = jest.fn();
    await render({
      ...userA,
      notificationsModule: notifications({ requestPermission: () => permission, displayNotification }),
    });
    await run((sdk) => sdk.setOnNewMessageReceived(onNewMessageReceived));
    await post("onNewMessageReceived", { accountId: 1, message: "secret", conversationId: 1, timestamp: 1 });
    await run((sdk) => sdk.logout());
    await act(async () => grantPermission());

    expect(displayNotification).not.toHaveBeenCalled();
    expect(onNewMessageReceived).not.toHaveBeenCalled();
  });

  it("starts a new session when update() switches to another user", async () => {
    await render(userA);
    await post("onMessengerInitialized");
    await run((sdk) => sdk.update({ appId: "APP", userId: "B" }));

    expect(html()).toContain('"user_id":"B"');
    expect(html()).not.toMatch(/hash-a|a@example\.com|Alice/);
    expect(html()).toContain(RESET_MARKER);
  });

  it("does not reload for an update of the same user", async () => {
    await render(userA);
    await post("onMessengerInitialized");
    const page = html();
    await run((sdk) => sdk.update({ appId: "APP", name: "Alicia" }));

    expect(html()).toBe(page);
    expect(mockInjectJavaScript).toHaveBeenCalledWith(expect.stringContaining('customerly.update({"name":"Alicia"'));
  });

  it("runs the calls made before the messenger is up, in order", async () => {
    await render({ appId: "APP" });
    await run((sdk) => {
      sdk.event("one");
      sdk.event("two");
    });
    expect(mockInjectJavaScript).not.toHaveBeenCalled();

    await post("onMessengerInitialized");
    expect(mockInjectJavaScript.mock.calls.flat()).toEqual([
      expect.stringContaining('customerly.event("one")'),
      expect.stringContaining('customerly.event("two")'),
    ]);
  });

  it("follows the identity props", async () => {
    await render(userA);
    await rerender({ appId: "APP", userId: "B" });
    expect(html()).toContain('"user_id":"B"');
    expect(html()).not.toContain("hash-a");

    await rerender({ appId: "APP" });
    expect(html()).not.toContain('"user_id"');
    expect(html()).toContain(RESET_MARKER);
  });

  it("does not send the other props again when the identity props change", async () => {
    await render({ ...userA, accentColor: "#111111", events: [{ name: "signup" }] });
    await post("onMessengerInitialized");
    await run((sdk) => sdk.update({ appId: "APP", accentColor: "#222222" }));
    await rerender({ appId: "APP", userId: "B", accentColor: "#111111", events: [{ name: "signup" }] });

    expect(html()).toContain("#222222");
    expect(html()).not.toContain("signup");
  });

  it("ignores a render that does not change the identity props", async () => {
    await render({ appId: "APP" });
    await post("onMessengerInitialized");
    await run((sdk) => sdk.update({ appId: "APP", userId: "A" }));
    const page = html();
    await rerender({ appId: "APP", accentColor: "#000000" });

    expect(html()).toBe(page);
  });

  it.each<[string, MessengerProps, MessengerProps, RegExp]>([
    [
      "an email to a user id",
      { appId: "APP", email: "a@example.com", name: "Alice" },
      { appId: "APP", userId: "B" },
      /a@|Alice/,
    ],
    [
      "a user id to an email",
      { appId: "APP", userId: "A", name: "Alice" },
      { appId: "APP", email: "b@example.com" },
      /user_id|Alice/,
    ],
  ])("starts a new session when the props go from %s", async (_, before, after, previousUser) => {
    await render(before);
    await post("onMessengerInitialized");
    await rerender(after);

    expect(html()).toContain(RESET_MARKER);
    expect(html().slice(html().indexOf("customerly.load("))).not.toMatch(previousUser);
  });

  it("starts a new session when the provider is mounted again for another user", async () => {
    await render(userA);
    await post("sessionReset");
    await act(async () => renderer.unmount());
    await render(userA);
    expect(html()).not.toContain(RESET_MARKER);

    const cancelDisplayedNotification = jest.fn(async () => {});
    await act(async () => renderer.unmount());
    await render({
      appId: "APP",
      email: "b@example.com",
      notificationsModule: notifications({
        getDisplayedNotifications: async () => [{ id: "customerly-message-1" }],
        cancelDisplayedNotification,
      }),
    });
    expect(html()).toContain(RESET_MARKER);
    expect(cancelDisplayedNotification).toHaveBeenCalled();
  });

  it("does not load the page of the previous user when it is ready only after the logout", async () => {
    let resolve = (_: string) => {};
    mockManufacturer.current = new Promise((done) => (resolve = done));
    await render(userA);
    mockManufacturer.current = Promise.resolve("Apple");
    await act(async () => {
      ref.current!.logout();
      resolve("Apple");
      for (let i = 0; i < 10; i++) {
        await Promise.resolve();
      }
    });

    expect(mockLoadedHtml).not.toHaveLength(0);
    expect(mockLoadedHtml.join()).not.toContain("hash-a");
  });

  it.each(["onContentProcessDidTerminate", "onRenderProcessGone"])(
    "reloads when the web content process dies (%s), at most once every 30 seconds",
    async (event) => {
      await render(userA);
      const first = webView();
      await act(async () => webView().props[event]());
      const second = webView();
      expect(second).not.toBe(first);

      await act(async () => webView().props[event]());
      await act(async () => jest.advanceTimersByTime(29_000));
      expect(webView()).toBe(second);

      await act(async () => jest.advanceTimersByTime(1_000));
      expect(webView()).not.toBe(second);
    },
  );

  it("does not reload for a WebView that was already replaced", async () => {
    await render(userA);
    const { onContentProcessDidTerminate } = webView().props;
    await act(async () => onContentProcessDidTerminate());
    const second = webView();
    await act(async () => onContentProcessDidTerminate());
    await act(async () => jest.advanceTimersByTime(60_000));

    expect(webView()).toBe(second);
  });

  it("waits for the foreground when the web content process dies in the background", async () => {
    await render(userA);
    const first = webView();
    await act(async () => mockAppStateListeners.current?.("background"));
    await act(async () => webView().props.onContentProcessDidTerminate());
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(webView()).toBe(first);

    await act(async () => mockAppStateListeners.current?.("active"));
    expect(webView()).not.toBe(first);
  });

  it("reloads on show() when the messenger could not be downloaded, and reports the failure", async () => {
    await render(userA);
    const onMessengerLoadFailed = jest.fn();
    await run((sdk) => sdk.setOnMessengerLoadFailed(onMessengerLoadFailed));
    const first = webView();
    await post("onLauncherLoadFailed");
    expect(onMessengerLoadFailed).toHaveBeenCalledWith({ message: expect.any(String) });
    expect(webView()).toBe(first);

    await run((sdk) => sdk.show());
    expect(webView()).not.toBe(first);
  });

  it("closes the chat with the back button while the messenger is not up", async () => {
    await render(userA);
    const onChatClosed = jest.fn();
    await run((sdk) => {
      sdk.setOnChatClosed(onChatClosed);
      sdk.show();
    });
    await act(async () => void mockBackListeners.current?.());

    expect(isVisible()).toBe(false);
    expect(onChatClosed).toHaveBeenCalledTimes(1);
  });

  it("keeps the calls that matter when too many events wait for the messenger", async () => {
    await render({ appId: "APP" });
    await run((sdk) => {
      for (let i = 1; i <= 100; i++) {
        sdk.event(`event-${i}`);
      }
      sdk.update({ appId: "APP", userId: "A" });
      sdk.showArticle(7);
    });
    await post("onMessengerInitialized");

    expect(injected("customerly.event")).toHaveLength(30);
    expect(injected('"event-100"')).toHaveLength(1);
    expect(injected("customerly.update")).toHaveLength(1);
    expect(injected("customerly.showArticle")).toHaveLength(1);
  });

  it("runs the waiting calls also when the first request of the messenger fails", async () => {
    await render({ appId: "APP" });
    await run((sdk) => sdk.update({ appId: "APP", userId: "A" }));
    await post("onMessengerLoadFailed", { status: 401 });

    expect(injected("customerly.update")).toHaveLength(1);
  });

  it("does not open the chat later when it was hidden while loading", async () => {
    await render(userA);
    await run((sdk) => {
      sdk.showArticle(7);
      sdk.sendNewMessage("hello");
      sdk.hide();
    });
    await post("onMessengerInitialized");

    expect(injected("customerly.").filter((script) => !script.includes("sendNewMessage"))).toEqual([]);
    expect(injected("sendNewMessage")).toHaveLength(1);
  });

  it("does not send an old message when the messenger comes up much later", async () => {
    await render(userA);
    await run((sdk) => sdk.sendNewMessage("hello"));
    await act(async () => jest.advanceTimersByTime(61_000));
    await post("onMessengerInitialized");

    expect(injected("sendNewMessage")).toEqual([]);
  });

  it("goes to the home on show() only when the messenger is already up", async () => {
    await render(userA);
    await run((sdk) => sdk.show());
    await post("onMessengerInitialized");
    expect(injected("customerly.open")).toHaveLength(1);
    expect(injected("_customerly_sdk.navigate")).toEqual([]);

    await run((sdk) => sdk.show());
    expect(injected("_customerly_sdk.navigate")).toHaveLength(1);
  });

  it("answers a count asked before the messenger is up", async () => {
    await render(userA);
    const count = ref.current!.getUnreadMessagesCount();
    expect(injected("unreadMessagesCount")).toEqual([]);

    await post("onMessengerInitialized");
    const [, id] = injected("unreadMessagesCount")[0].match(/id: '(\w+)'/)!;
    await postRaw({ type: "jsInvocationResult", id, result: 3, token: token() });
    await expect(count).resolves.toBe(3);
  });

  it("rejects a count that gets no answer, or whose user logs out", async () => {
    await render(userA);
    const timedOut = expect(ref.current!.getUnreadMessagesCount()).rejects.toThrow("Timed out");
    await act(async () => jest.advanceTimersByTime(10_000));
    await timedOut;

    const loggedOut = expect(ref.current!.getUnreadMessagesCount()).rejects.toThrow("reloaded");
    await run((sdk) => sdk.logout());
    await loggedOut;
  });

  it("removes a notification that was being posted during the logout", async () => {
    let finish = () => {};
    const cancelDisplayedNotification = jest.fn(async () => {});
    const displayNotification = jest.fn(
      (_: { id?: string }) => new Promise<string>((resolve) => (finish = () => resolve("id"))),
    );
    await render({
      ...userA,
      notificationsModule: notifications({ displayNotification, cancelDisplayedNotification }),
    });
    await post("onNewMessageReceived", { accountId: 1, message: "secret", conversationId: 1, timestamp: 1 });
    await run((sdk) => sdk.logout());
    await act(async () => finish());

    expect(cancelDisplayedNotification).toHaveBeenCalledWith(displayNotification.mock.calls[0][0].id);
  });

  it("removes only its own notifications on logout", async () => {
    const cancelDisplayedNotification = jest.fn(async () => {});
    await render({
      ...userA,
      notificationsModule: notifications({
        getDisplayedNotifications: async () => [{ id: "customerly-message-1" }, { id: "host-app" }, {}],
        cancelDisplayedNotification,
      }),
    });
    await run((sdk) => sdk.logout());

    expect(cancelDisplayedNotification.mock.calls).toEqual([["customerly-message-1"]]);
  });

  it.each([
    [1, { accountId: 1, message: "hello", conversationId: 7 }],
    [0, { accountId: 1, message: { text: "hello" }, conversationId: 7 }],
    [0, { accountId: 1, message: "hello", conversationId: { id: 7 } }],
    [0, { accountId: 1, message: "hello" }],
  ])("posts %d notifications for %j", async (times, data) => {
    const displayNotification = jest.fn(async () => "id");
    await render({
      ...userA,
      notificationsModule: notifications({ displayNotification }),
    });
    await post("onNewMessageReceived", data);

    expect(displayNotification).toHaveBeenCalledTimes(times);
  });

  it.each([
    [7, { id: "customerly-message-1", data: { conversationId: "7" } }],
    [7, { id: "from-an-older-version", data: { accountId: 1, message: "hello", conversationId: 7 } }],
    [undefined, { id: "host-app", data: { conversationId: 7 } }],
    [undefined, { id: "customerly-message-1", data: { conversationId: "x" } }],
  ])("opens conversation %p when %j is tapped", async (conversationId, notification) => {
    const navigate = jest.spyOn(Customerly, "navigateToConversation").mockImplementation(() => {});
    const show = jest.spyOn(Customerly, "show").mockImplementation(() => {});
    await render({
      ...userA,
      notificationsModule: notifications({ getInitialNotification: async () => ({ notification }) }),
    });

    expect(navigate.mock.calls).toEqual(conversationId === undefined ? [] : [[conversationId]]);
    navigate.mockRestore();
    show.mockRestore();
  });

  it("gets the result of an async call from a script that uses the page's own bridge function", async () => {
    await render(userA);
    await post("onMessengerInitialized");
    const page = {
      window: { location: { origin: "https://customerly.io" } },
      customerly: { unreadMessagesCount: 3 },
      _customerlyPost: (message: object) =>
        void webView().props.onMessage({ nativeEvent: { data: JSON.stringify({ ...message, token: token() }) } }),
    };
    mockInjectJavaScript.mockImplementationOnce((script: string) => {
      expect(script).not.toContain(token());
      new Function(...Object.keys(page), script)(...Object.values(page));
    });

    await expect(ref.current!.getUnreadMessagesCount()).resolves.toBe(3);
  });

  it.each([
    ["https://example.com/", true, 1],
    ["myapp://home", true, 0],
    ["tel:+391234", false, 0],
  ])("on a navigation to %s (top frame: %p) calls the OS %d times", async (url, isTopFrame, times) => {
    const openURL = jest.mocked(Linking.openURL).mockClear().mockResolvedValue(true);
    await render(userA);

    expect(webView().props.onShouldStartLoadWithRequest({ url, isTopFrame })).toBe(false);
    expect(openURL).toHaveBeenCalledTimes(times);
  });

  it.each([
    ["https://example.com/", 1],
    ["https://customerly.io/", 1],
    ["https://customerly.io/#section", 0],
    ["about:blank", 0],
    ["myapp://home", 0],
  ])("on a link to %s that opens a new window calls the OS %d times", async (targetUrl, times) => {
    const openURL = jest.mocked(Linking.openURL).mockClear().mockResolvedValue(true);
    await render(userA);
    webView().props.onOpenWindow({ nativeEvent: { targetUrl } });

    expect(openURL).toHaveBeenCalledTimes(times);
  });

  it.each<[string, () => boolean | void, number]>([
    ["is not opened when the host app handles it", () => true, 0],
    ["is opened when the host app does not handle it", () => undefined, 1],
    [
      "is opened when the handler throws",
      () => {
        throw new Error("host app error");
      },
      1,
    ],
  ])("a link %s", async (_, handler, times) => {
    const openURL = jest.mocked(Linking.openURL).mockClear().mockResolvedValue(true);
    const onLinkPress = jest.fn(handler);
    await render({ ...userA, onLinkPress });
    webView().props.onOpenWindow({ nativeEvent: { targetUrl: "https://example.com/" } });
    webView().props.onOpenWindow({ nativeEvent: { targetUrl: "myapp://home" } });

    expect(onLinkPress.mock.calls).toEqual([["https://example.com/"]]);
    expect(openURL).toHaveBeenCalledTimes(times);
  });
});
