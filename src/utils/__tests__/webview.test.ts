jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("react-native-device-info", () => ({
  __esModule: true,
  default: {
    getApplicationName: () => "MyApp",
    getVersion: () => "2.3.4",
    getManufacturer: async () => "Apple",
    getModel: () => "iPhone15,2",
    getDevice: async () => "d2221",
    getSystemVersion: () => "17.4",
  },
}));

import { Platform } from "react-native";
import { SDK_VERSION } from "../../constants/version";
import { InternalCustomerlySettings } from "../../typings/customerly-settings";
import { isMessengerUrl } from "../url";
import { createHTML, onlyInMessengerPage } from "../webview";

const OPTIONS = { bridgeToken: "TOKEN" };

const setOS = (os: string) => {
  (Platform as { OS: string }).OS = os;
};

describe("createHTML", () => {
  afterEach(() => setOS("ios"));

  it("injects sdkMode, disableAutofocus and the settings", async () => {
    const html = await createHTML({ app_id: "APP123" }, OPTIONS);
    expect(html).toContain('"sdkMode":true');
    expect(html).toContain('"disableAutofocus":true');
    expect(html).toContain('"app_id":"APP123"');
  });

  it("includes device tech info", async () => {
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    expect(html).toContain('"app_name":"MyApp"');
    expect(html).toContain('"app_version":"2.3.4"');
    expect(html).toContain('"os_version":"17.4"');
    expect(html).toContain('"os":"ios"');
    expect(html).toContain(`"sdk_version":"${SDK_VERSION}"`);
  });

  it("formats the iOS device string as '<manufacturer> <model>'", async () => {
    setOS("ios");
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    expect(html).toContain('"device":"Apple iPhone15,2"');
  });

  it("formats the Android device string with the build device in parentheses", async () => {
    setOS("android");
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    expect(html).toContain('"device":"Apple iPhone15,2 (d2221)"');
  });

  it("pins the host document so the keyboard cannot displace the messenger", async () => {
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    expect(html).toContain("html,body{margin:0;padding:0;height:100%;overflow:hidden;}");
  });

  it("keeps the viewport meta so the page is laid out at device width", async () => {
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1.0">');
  });

  it("forwards messenger load failures to React Native with their status and message", async () => {
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    expect(html).toContain("customerly.onMessengerLoadFailed = function(failure)");
    expect(html).toContain('type: "onMessengerLoadFailed"');
    expect(html).toContain("data: {status: failure && failure.status, message: failure && failure.message}");
  });

  describe("stored session", () => {
    const token = (iat: number) => `h.${Buffer.from(JSON.stringify({ iat })).toString("base64url")}.s`;

    const loadPage = async (cookies: Record<string, string>, storage: Record<string, string>, resetSession = false) => {
      const html = await createHTML({ app_id: "APP" }, { ...OPTIONS, resetSession });
      const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("!function"));
      const document = {
        get cookie() {
          return Object.entries(cookies)
            .map(([name, value]) => `${name}=${value}`)
            .join("; ");
        },
        set cookie(value: string) {
          const [name, content] = value.split(";")[0].split("=");
          cookies[name] = content;
        },
      };
      const localStorage = Object.create({
        getItem: (key: string) => storage[key] ?? null,
        setItem: (key: string, value: string) => void (storage[key] = value),
        removeItem: (key: string) => delete storage[key],
      });
      Object.keys(storage).forEach((key) => (localStorage[key] = storage[key]));
      const postMessage = jest.fn();
      new Function("document", "window", "localStorage", script)(
        document,
        { ReactNativeWebView: { postMessage } },
        localStorage,
      );
      return postMessage;
    };

    it("is kept by default", async () => {
      const cookies = { customerly_jwt: token(100) };
      const postMessage = await loadPage(cookies, {});
      expect(cookies.customerly_jwt).toBe(token(100));
      expect(postMessage).not.toHaveBeenCalled();
    });

    it("is emptied by a reset, with the messenger's own storage, and confirmed", async () => {
      const cookies = { customerly_jwt: token(100), customerly_lead_hash: "x", customerly_identity: "x", host: "kept" };
      const storage = { "customerly_messenger/stats": "x", host: "kept" };
      const postMessage = await loadPage(cookies, storage, true);

      expect(cookies).toEqual({
        customerly_jwt: "",
        customerly_lead_hash: "",
        customerly_identity: "",
        customerly_sid: "",
        host: "kept",
      });
      expect(storage).toEqual({ "customerly_sdk/session_ended_at": "100", host: "kept" });
      expect(postMessage).toHaveBeenCalledWith('{"type":"sessionReset","token":"TOKEN"}');
    });

    it("is refused when a token from before the logout comes back, and kept when it is newer", async () => {
      const storage = {};
      await loadPage({ customerly_jwt: token(100) }, storage, true);

      const restored = { customerly_jwt: token(100), customerly_identity: "a" };
      await loadPage(restored, storage);
      expect(restored).toMatchObject({ customerly_jwt: "", customerly_identity: "" });

      const next = { customerly_jwt: token(101) };
      await loadPage(next, storage);
      expect(next.customerly_jwt).toBe(token(101));
    });
  });

  it("reports a launcher that cannot be downloaded", async () => {
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
    const postMessage = jest.fn();
    const launcher: { onerror?: () => void } = {};
    const window = { ReactNativeWebView: { postMessage } } as Record<string, unknown>;
    const document = {
      cookie: "",
      createElement: () => launcher,
      getElementsByTagName: () => [{ parentNode: { insertBefore: () => {} } }],
    };
    // The snippet defines `customerly` on window, where the rest of the script reads it as a global.
    new Function("window", "document", `with (window) { ${script} }`)(window, document);
    launcher.onerror?.();

    expect(postMessage).toHaveBeenCalledWith('{"type":"onLauncherLoadFailed","token":"TOKEN"}');
  });

  describe("script-tag safety (XSS)", () => {
    it("escapes </script> in a host-supplied value so it cannot break out of the tag", async () => {
      const settings: InternalCustomerlySettings = { app_id: "APP", name: "</script><script>alert(1)</script>" };
      const html = await createHTML(settings, OPTIONS);

      // The raw breakout sequence must not survive.
      expect(html).not.toContain("</script><script>alert(1)");
      // It must be escaped instead.
      expect(html).toContain("\\u003c/script>");
      // Exactly one real closing </script> remains (the template's own).
      expect(html.match(/<\/script>/g) ?? []).toHaveLength(1);
    });

    it("escapes a lone < inside any string value", async () => {
      const settings: InternalCustomerlySettings = { app_id: "APP", name: "a < b" };
      const html = await createHTML(settings, OPTIONS);
      expect(html).toContain('"name":"a \\u003c b"');
    });
  });
});

describe("bridge token", () => {
  it("goes out with every message, over anything the payload carries", async () => {
    const html = await createHTML({ app_id: "APP" }, OPTIONS);
    const postMessage = jest.fn();
    const window = { ReactNativeWebView: { postMessage } };
    const helper = html.slice(html.indexOf("function _customerlyPost"), html.indexOf("function _customerlyTokenDates"));
    new Function("window", `${helper}; _customerlyPost({type: "x", token: "forged"})`)(window);

    expect(postMessage).toHaveBeenCalledWith('{"type":"x","token":"TOKEN"}');
    expect(html.match(/ReactNativeWebView\.postMessage/g)).toHaveLength(1);
  });

  it("leaves a page script that parses", async () => {
    const html = await createHTML({ app_id: "APP" }, { ...OPTIONS, resetSession: true });
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
    expect(() => new Function(script)).not.toThrow();
  });
});

describe("onlyInMessengerPage", () => {
  it.each([
    ["https://customerly.io", 1],
    ["https://example.com", 0],
  ])("on %s runs the script %d times", (origin, times) => {
    const run = jest.fn();
    new Function("window", "run", onlyInMessengerPage("run()"))({ location: { origin } }, run);
    expect(run).toHaveBeenCalledTimes(times);
  });
});

describe("isMessengerUrl", () => {
  it("accepts only the messenger page", () => {
    expect(isMessengerUrl("https://customerly.io/")).toBe(true);
    expect(isMessengerUrl("https://customerly.io/#top")).toBe(true);
    expect(isMessengerUrl("about:blank")).toBe(true);
    expect(isMessengerUrl("https://customerly.io/pricing")).toBe(false);
    expect(isMessengerUrl("https://customerly.io.example.com/")).toBe(false);
    expect(isMessengerUrl("https://example.com/")).toBe(false);
  });
});
