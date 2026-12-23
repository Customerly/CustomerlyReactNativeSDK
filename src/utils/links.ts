import { Linking } from "react-native";
import { isMessengerUrl } from "./webview";

export type NavigationRequest = {
  url: string;
  isTopFrame?: boolean;
};

/** What to do with a navigation: let the WebView load it, hand it to the OS, or drop it. */
export type NavigationAction = "load" | "openExternally" | "block";

const EXTERNAL_SCHEMES = ["http", "https", "mailto", "tel", "sms"];
const FRAME_SCHEMES = ["https", "about"];

const getScheme = (url: string): string | undefined => /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase();

export const getNavigationAction = ({ url, isTopFrame }: NavigationRequest): NavigationAction => {
  if (isMessengerUrl(url)) {
    return "load";
  }

  const scheme = getScheme(url) ?? "";

  // Only iOS tells the frames apart. Android reports every request as coming from the top frame, but
  // it never asks about the http(s) pages that load in a frame.
  if (isTopFrame === false) {
    return FRAME_SCHEMES.includes(scheme) ? "load" : "block";
  }

  return EXTERNAL_SCHEMES.includes(scheme) ? "openExternally" : "block";
};

/** Applies {@link getNavigationAction} and tells the WebView whether to load the URL itself. */
export const handleNavigationRequest = (request: NavigationRequest): boolean => {
  const { url } = request;
  const action = getNavigationAction(request);

  if (action === "block" && __DEV__) {
    console.warn(`[Customerly] Blocked the navigation to "${url}".`);
  }

  if (action === "openExternally") {
    Linking.openURL(url).catch((error) => {
      if (__DEV__) {
        console.warn(`[Customerly] Could not open "${url}".`, error);
      }
    });
  }

  return action === "load";
};

export const handleOpenWindow = ({ nativeEvent }: { nativeEvent: { targetUrl: string } }): void => {
  handleNavigationRequest({ url: nativeEvent.targetUrl });
};
