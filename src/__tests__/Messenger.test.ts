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
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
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
    getManufacturer: async () => "Apple",
    getModel: () => "iPhone",
    getSystemVersion: () => "17.4",
  },
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("../components/KeyboardAvoidingView", () => ({ __esModule: true, default: "KeyboardAvoidingView" }));
jest.mock("react-native-webview", () => {
  const { createElement, forwardRef, useImperativeHandle } = jest.requireActual("react");
  return {
    WebView: forwardRef((props: object, ref: unknown) => {
      useImperativeHandle(ref, () => ({ injectJavaScript: mockInjectJavaScript }));
      return createElement("MockWebView", props);
    }),
  };
});

import { createElement, createRef } from "react";
import { Linking } from "react-native";
import { act, create, ReactTestRenderer } from "react-test-renderer";
import { Customerly } from "../Customerly";
import Messenger, { MessengerProps } from "../Messenger";
import { SdkMethods } from "../typings/sdk-methods";

const mockInjectJavaScript = jest.fn();
const mockAppStateListeners: { current?: (state: string) => void } = {};

Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true });

const RESET_MARKER = '"sessionReset"';
const userA: MessengerProps = { appId: "APP", userId: "A", email: "a@example.com", emailHash: "hash-a", name: "Alice" };

describe("Messenger session", () => {
  let renderer: ReactTestRenderer;
  let ref: ReturnType<typeof createRef<SdkMethods>>;

  const render = async (props: MessengerProps) => {
    ref = createRef<SdkMethods>();
    await act(async () => {
      renderer = create(createElement(Messenger, { ...props, ref }));
    });
  };
  const rerender = (props: MessengerProps) =>
    act(async () => renderer.update(createElement(Messenger, { ...props, ref })));
  const webView = () => renderer.root.findByType("MockWebView" as never);
  const html = (): string => webView().props.source.html;
  const token = (): string => html().match(/token: "(\w+)"/)![1];
  // Not awaited: the handler may be waiting for the notification module.
  const post = (type: string, data?: unknown) =>
    act(
      async () =>
        void webView().props.onMessage({ nativeEvent: { data: JSON.stringify({ type, data, token: token() }) } }),
    );
  const run = (action: (sdk: SdkMethods) => void) => act(async () => action(ref.current!));

  beforeEach(() => {
    jest.useFakeTimers();
    mockInjectJavaScript.mockClear();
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

  it("logs out and notifies the host app while the messenger is still loading", async () => {
    await render(userA);
    const onChatClosed = jest.fn();
    await run((sdk) => {
      sdk.setOnChatClosed(onChatClosed);
      sdk.event("from-a");
      sdk.logout();
    });
    await post("onMessengerInitialized");

    expect(html()).not.toContain("hash-a");
    expect(onChatClosed).toHaveBeenCalledTimes(1);
    expect(mockInjectJavaScript).not.toHaveBeenCalledWith(expect.stringContaining("from-a"));
  });

  it("completes the logout when the host app's callback throws", async () => {
    await render(userA);
    await run((sdk) => {
      sdk.setOnChatClosed(() => {
        throw new Error("host app error");
      });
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
    expect(mockInjectJavaScript).toHaveBeenCalledWith(expect.stringContaining("customerly_jwt"));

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

  it("does not hand a message of the previous user to the host app after the logout", async () => {
    let grantPermission = () => {};
    const permission = new Promise<{ authorizationStatus: number }>((resolve) => {
      grantPermission = () => resolve({ authorizationStatus: 1 });
    });
    const displayNotification = jest.fn(async () => "id");
    const onNewMessageReceived = jest.fn();
    await render({
      ...userA,
      notificationsModule: {
        requestPermission: () => permission,
        createChannel: async ({ id }) => id,
        displayNotification,
        onForegroundEvent: () => () => {},
        getInitialNotification: async () => null,
      },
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

  it("reloads once when the web content process dies, then waits for the next foreground", async () => {
    await render(userA);
    const first = webView().props.source.html && webView();
    await act(async () => webView().props.onContentProcessDidTerminate());
    const second = webView();
    expect(second).not.toBe(first);

    await act(async () => webView().props.onContentProcessDidTerminate());
    expect(webView()).toBe(second);

    await act(async () => mockAppStateListeners.current?.("background"));
    await act(async () => mockAppStateListeners.current?.("active"));
    expect(webView()).not.toBe(second);
  });

  it("removes only its own notifications on logout", async () => {
    const cancelDisplayedNotification = jest.fn(async () => {});
    await render({
      ...userA,
      notificationsModule: {
        requestPermission: async () => ({ authorizationStatus: 1 }),
        createChannel: async ({ id }) => id,
        displayNotification: async () => "id",
        onForegroundEvent: () => () => {},
        getInitialNotification: async () => null,
        getDisplayedNotifications: async () => [{ id: "customerly-message-1" }, { id: "host-app" }, {}],
        cancelDisplayedNotification,
      },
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
      notificationsModule: {
        requestPermission: async () => ({ authorizationStatus: 1 }),
        createChannel: async ({ id }) => id,
        displayNotification,
        onForegroundEvent: () => () => {},
        getInitialNotification: async () => null,
      },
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
      notificationsModule: {
        requestPermission: async () => ({ authorizationStatus: 1 }),
        createChannel: async ({ id }) => id,
        displayNotification: async () => "id",
        onForegroundEvent: () => () => {},
        getInitialNotification: async () => ({ notification }),
      },
    });

    expect(navigate.mock.calls).toEqual(conversationId === undefined ? [] : [[conversationId]]);
    navigate.mockRestore();
    show.mockRestore();
  });

  it("gets the result of an async call from a script that uses the page's own bridge function", async () => {
    await render(userA);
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

  it("empties the cookies on logout only in the messenger page", async () => {
    await render(userA);
    await run((sdk) => sdk.logout());
    const script = mockInjectJavaScript.mock.calls
      .map(([call]) => call)
      .find((call) => call.includes("customerly_jwt"));
    const document = { cookie: "" };
    const runOn = (origin: string) => new Function("window", "document", script)({ location: { origin } }, document);

    runOn("https://example.com");
    expect(document.cookie).toBe("");
    runOn("https://customerly.io");
    expect(document.cookie).not.toBe("");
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
    ["myapp://home", 0],
  ])("on a link to %s that opens a new window calls the OS %d times", async (targetUrl, times) => {
    const openURL = jest.mocked(Linking.openURL).mockClear().mockResolvedValue(true);
    await render(userA);
    webView().props.onOpenWindow({ nativeEvent: { targetUrl } });

    expect(openURL).toHaveBeenCalledTimes(times);
  });
});
