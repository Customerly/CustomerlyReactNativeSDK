import { Linking } from "react-native";
import { isMessengerUrl, MESSENGER_URL } from "./url";

export type NavigationRequest = {
  url: string;
  isTopFrame?: boolean;
};

/** Returns `true` when the host app handled the link. */
export type LinkPressHandler = (url: string) => boolean | void;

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

const isHandledByHost = (url: string, onLinkPress?: LinkPressHandler): boolean => {
  try {
    return onLinkPress?.(url) === true;
  } catch (error) {
    if (__DEV__) {
      console.warn("[Customerly] The onLinkPress handler threw.", error);
    }
    return false;
  }
};

const applyAction = (action: NavigationAction, url: string, onLinkPress?: LinkPressHandler): void => {
  if (action === "block" && __DEV__) {
    console.warn(`[Customerly] Blocked the navigation to "${url}".`);
  }

  if (action === "openExternally" && !isHandledByHost(url, onLinkPress)) {
    Linking.openURL(url).catch((error) => {
      if (__DEV__) {
        console.warn(`[Customerly] Could not open "${url}".`, error);
      }
    });
  }
};

/** Applies {@link getNavigationAction} and tells the WebView whether to load the URL itself. */
export const handleNavigationRequest = (request: NavigationRequest, onLinkPress?: LinkPressHandler): boolean => {
  const action = getNavigationAction(request);
  applyAction(action, request.url, onLinkPress);

  return action === "load";
};

/**
 * Same rule for a link that opens a new window, which the WebView never loads. The address of the
 * messenger page is then the Customerly website; with a `#` it is an anchor inside an article, and
 * stays without effect.
 */
export const handleNewWindow = (url: string, onLinkPress?: LinkPressHandler): void =>
  applyAction(url === MESSENGER_URL ? "openExternally" : getNavigationAction({ url }), url, onLinkPress);
