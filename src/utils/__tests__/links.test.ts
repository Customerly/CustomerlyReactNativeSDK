jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("react-native-device-info", () => ({}));

import { getNavigationAction } from "../links";

describe("getNavigationAction", () => {
  it.each(["https://customerly.io/", "about:blank"])("loads the messenger page %s", (url) => {
    expect(getNavigationAction({ url, isTopFrame: true })).toBe("load");
  });

  it.each([
    "https://example.com/",
    "http://example.com/",
    "HTTPS://EXAMPLE.COM/",
    "https://customerly.io/pricing",
    "mailto:a@example.com",
    "tel:+391234",
    "sms:+391234",
  ])("opens %s outside the app", (url) => {
    expect(getNavigationAction({ url, isTopFrame: true })).toBe("openExternally");
    expect(getNavigationAction({ url })).toBe("openExternally");
  });

  it.each([
    "myapp://home",
    "intent://x#Intent;end",
    "file:///etc/hosts",
    "javascript:alert(1)",
    "data:text/html,x",
    "",
  ])("blocks %p", (url) => {
    expect(getNavigationAction({ url, isTopFrame: true })).toBe("block");
    expect(getNavigationAction({ url, isTopFrame: false })).toBe("block");
  });

  it.each([
    ["https://www.youtube.com/embed/x", "load"],
    ["about:srcdoc", "load"],
    ["http://example.com/", "block"],
    ["tel:+391234", "block"],
    ["mailto:a@example.com", "block"],
  ])("never opens %s outside the app when a frame loads it", (url, action) => {
    expect(getNavigationAction({ url, isTopFrame: false })).toBe(action);
  });
});
