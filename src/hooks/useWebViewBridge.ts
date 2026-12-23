import { RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, AppStateStatus } from "react-native";
import { WebView } from "react-native-webview";
import { InternalCustomerlySettings } from "../typings/customerly-settings";
import { isSessionResetPending, requestSessionReset } from "../utils/session";
import { generateRandomString } from "../utils/string";
import { createHTML, END_SESSION_SCRIPT, onlyInMessengerPage } from "../utils/webview";

const BACKGROUND_RELOAD_TIMEOUT = 4 * 60 * 1000; // 4 minutes in milliseconds
const JS_INVOCATION_TIMEOUT = 10 * 1000; // 10 seconds
const WEBVIEW_KEY_LENGTH = 32;
const LOST_PAGE_RELOAD_INTERVAL = 30 * 1000; // 30 seconds
const QUEUED_NAVIGATION_LIFETIME = 60 * 1000; // 1 minute
// The messenger refuses longer bursts.
const MAX_QUEUED_TRACKING_CALLS = 30;

/**
 * How a call made before the messenger is up waits for it:
 * - `navigation` opens something on screen: dropped when the chat is hidden, or when it is too old.
 * - `message` sends something for the user: dropped only when it is too old.
 * - `tracking` can come in any number: only the latest ones are kept.
 * - `state` always reaches the messenger.
 */
export type CallKind = "navigation" | "message" | "tracking" | "state";

type QueuedCall = {
  script: string;
  kind: CallKind;
  queuedAt: number;
  invocationId?: string;
};

type PendingInvocation = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  isSent: boolean;
};

export type InvocationResult = { id: string; result?: unknown; error?: string };

export type WebViewBridge = ReturnType<typeof useWebViewBridge>;

const isExpired = ({ kind, queuedAt }: QueuedCall): boolean =>
  (kind === "navigation" || kind === "message") && Date.now() - queuedAt > QUEUED_NAVIGATION_LIFETIME;

const enqueue = (queue: QueuedCall[], call: QueuedCall): QueuedCall[] => {
  const trackingCalls = queue.filter(({ kind }) => kind === "tracking");

  if (call.kind !== "tracking" || trackingCalls.length < MAX_QUEUED_TRACKING_CALLS) {
    return [...queue, call];
  }

  if (__DEV__) {
    console.warn("[Customerly] Too many events and attributes before the messenger is ready: dropped the oldest one.");
  }
  return [...queue.filter((queued) => queued !== trackingCalls[0]), call];
};

/** Owns the WebView page: its HTML, when it is rebuilt, and the calls that run in it. */
export const useWebViewBridge = (settingsRef: RefObject<InternalCustomerlySettings>) => {
  const webViewRef = useRef<WebView>(null);
  const appStateRef = useRef(AppState.currentState);
  const backgroundTimestampRef = useRef<number | null>(null);

  // Also the token that the page sends with every bridge message.
  const [webViewKey, setWebViewKey] = useState(() => generateRandomString(WEBVIEW_KEY_LENGTH));
  const webViewKeyRef = useRef(webViewKey);
  const [html, setHtml] = useState<string>();

  const isPageReadyRef = useRef(false);
  const queueRef = useRef<QueuedCall[]>([]);
  const pendingInvocationsRef = useRef<Record<string, PendingInvocation>>({});

  const isReloadNeededRef = useRef(false);
  const lastLostPageReloadRef = useRef(0);
  const lostPageReloadTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const rejectInvocations = useCallback((shouldReject: (invocation: PendingInvocation) => boolean) => {
    Object.entries(pendingInvocationsRef.current).forEach(([id, invocation]) => {
      if (shouldReject(invocation)) {
        clearTimeout(invocation.timer);
        delete pendingInvocationsRef.current[id];
        invocation.reject(new Error("WebView was reloaded before the response arrived"));
      }
    });
  }, []);

  const reloadPage = useCallback(() => {
    clearTimeout(lostPageReloadTimerRef.current);
    isPageReadyRef.current = false;
    isReloadNeededRef.current = false;
    rejectInvocations(({ isSent }) => isSent);
    // The old document holds the old settings, so it must not be the one the new WebView loads.
    setHtml(undefined);
    webViewKeyRef.current = generateRandomString(WEBVIEW_KEY_LENGTH);
    setWebViewKey(webViewKeyRef.current);
  }, [rejectInvocations]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const generatedHtml = await createHTML(settingsRef.current, {
        bridgeToken: webViewKey,
        resetSession: isSessionResetPending(),
      });
      // The key can already be a newer one that React has not rendered yet.
      if (!cancelled && webViewKeyRef.current === webViewKey) {
        setHtml(generatedHtml);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [settingsRef, webViewKey]);

  useEffect(
    () => () => {
      clearTimeout(lostPageReloadTimerRef.current);
      rejectInvocations(() => true);
    },
    [rejectInvocations],
  );

  const run = useCallback((call: QueuedCall) => {
    if (!isPageReadyRef.current || !webViewRef.current) {
      queueRef.current = enqueue(queueRef.current, call);
      return;
    }

    if (call.invocationId) {
      const invocation = pendingInvocationsRef.current[call.invocationId];
      if (!invocation) {
        return;
      }
      invocation.isSent = true;
    }

    webViewRef.current.injectJavaScript(onlyInMessengerPage(call.script));
  }, []);

  const evaluateJavaScript = useCallback(
    (script: string, kind: CallKind = "state") => run({ script, kind, queuedAt: Date.now() }),
    [run],
  );

  const evaluateJavaScriptAsync = useCallback(
    (script: string) =>
      new Promise((resolve, reject) => {
        const invocationId = generateRandomString(10);

        const timer = setTimeout(() => {
          delete pendingInvocationsRef.current[invocationId];
          reject(new Error("Timed out waiting for the WebView response"));
        }, JS_INVOCATION_TIMEOUT);

        pendingInvocationsRef.current[invocationId] = { resolve, reject, timer, isSent: false };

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

        run({ script: wrappedScript, kind: "state", queuedAt: Date.now(), invocationId });
      }),
    [run],
  );

  const handleInvocationResult = useCallback(({ id, result, error }: InvocationResult) => {
    const invocation = pendingInvocationsRef.current[id];
    if (!invocation) {
      return;
    }

    clearTimeout(invocation.timer);
    delete pendingInvocationsRef.current[id];

    if (error) {
      invocation.reject(new Error(error));
    } else {
      invocation.resolve(result);
    }
  }, []);

  const dropQueuedNavigation = useCallback(() => {
    queueRef.current = queueRef.current.filter(({ kind }) => kind !== "navigation");
  }, []);

  const handlePageReady = useCallback(() => {
    isPageReadyRef.current = true;

    const queue = queueRef.current;
    queueRef.current = [];
    queue.filter((call) => !isExpired(call)).forEach(run);
  }, [run]);

  /** The page is unusable: the next foreground or `show()` rebuilds it. */
  const requireReload = useCallback(() => {
    isPageReadyRef.current = false;
    isReloadNeededRef.current = true;
  }, []);

  const reloadIfNeeded = useCallback(() => {
    if (isReloadNeededRef.current) {
      reloadPage();
    }
  }, [reloadPage]);

  const isCurrentPage = useCallback(() => webViewKeyRef.current === webViewKey, [webViewKey]);

  /** The web content process died, or another page took over the WebView. */
  const handlePageLost = useCallback(() => {
    // A WebView that is being replaced can still report events, and one takeover reports several.
    if (!isCurrentPage()) {
      return;
    }

    requireReload();

    // In the background, or if the timer ends there, the next foreground reloads.
    const reload = () => {
      if (isReloadNeededRef.current && appStateRef.current === "active") {
        lastLostPageReloadRef.current = Date.now();
        reloadPage();
      }
    };

    const timeSinceLastReload = Date.now() - lastLostPageReloadRef.current;
    clearTimeout(lostPageReloadTimerRef.current);

    if (timeSinceLastReload >= LOST_PAGE_RELOAD_INTERVAL) {
      reload();
    } else {
      lostPageReloadTimerRef.current = setTimeout(reload, LOST_PAGE_RELOAD_INTERVAL - timeSinceLastReload);
    }
  }, [isCurrentPage, reloadPage, requireReload]);

  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      const wasActive = appStateRef.current === "active";
      const isNowActive = nextAppState === "active";

      appStateRef.current = nextAppState;

      if (wasActive && !isNowActive) {
        backgroundTimestampRef.current = Date.now();
      } else if (!wasActive && isNowActive) {
        const backgroundTimestamp = backgroundTimestampRef.current;
        backgroundTimestampRef.current = null;

        const isStale = backgroundTimestamp !== null && Date.now() - backgroundTimestamp > BACKGROUND_RELOAD_TIMEOUT;
        if (isStale || isReloadNeededRef.current) {
          reloadPage();
        }
      }
    };

    const subscription = AppState.addEventListener("change", handleAppStateChange);

    return () => subscription?.remove();
  }, [reloadPage]);

  /** Ends the stored session and rebuilds the page from the current settings, dropping the waiting calls. */
  const restartSession = useCallback(() => {
    requestSessionReset();
    // Also from the current page: the provider may be unmounted before the next one loads.
    webViewRef.current?.injectJavaScript(onlyInMessengerPage(END_SESSION_SCRIPT));
    queueRef.current = [];
    rejectInvocations(() => true);
    reloadPage();
  }, [rejectInvocations, reloadPage]);

  const isPageReady = useCallback(() => isPageReadyRef.current, []);

  return useMemo(
    () => ({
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
      restartSession,
      handlePageReady,
      handleInvocationResult,
      handlePageLost,
    }),
    [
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
      restartSession,
      handlePageReady,
      handleInvocationResult,
      handlePageLost,
    ],
  );
};
