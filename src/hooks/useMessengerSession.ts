import { RefObject, useCallback, useEffect, useRef } from "react";
import { CustomerlySettings, InternalCustomerlySettings } from "../typings/customerly-settings";
import {
  clearIdentity,
  isAnotherIdentity,
  isDifferentUser,
  isIdentified,
  mergeSettings,
  pickUserProps,
} from "../utils/identity";
import { buildJsCall } from "../utils/js";
import { rememberIdentity } from "../utils/session";
import { getInternalSettings } from "../utils/settings";
import { WebViewBridge } from "./useWebViewBridge";

type UseMessengerSessionProps = {
  settingsProps: CustomerlySettings;
  settingsRef: RefObject<InternalCustomerlySettings>;
  bridge: Pick<WebViewBridge, "evaluateJavaScript" | "restartSession">;
  cancelNotifications: () => Promise<void>;
  closeChat: () => void;
};

/** Decides whose session the messenger runs, from the identity props, `update()` and `logout()`. */
export const useMessengerSession = ({
  settingsProps,
  settingsRef,
  bridge: { evaluateJavaScript, restartSession },
  cancelNotifications,
  closeChat,
}: UseMessengerSessionProps) => {
  const sessionRef = useRef(0);

  const applySettings = useCallback(
    (newSettings: InternalCustomerlySettings) => {
      settingsRef.current = newSettings;
      rememberIdentity(newSettings);
    },
    [settingsRef],
  );

  const startNewSession = useCallback(
    (newSettings: InternalCustomerlySettings) => {
      sessionRef.current += 1;
      applySettings(newSettings);
      cancelNotifications();
      restartSession();
    },
    [applySettings, cancelNotifications, restartSession],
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
    [applySettings, evaluateJavaScript, settingsRef, startNewSession],
  );

  const logout = useCallback(() => {
    startNewSession(clearIdentity(settingsRef.current));
    closeChat();
  }, [closeChat, settingsRef, startNewSession]);

  const userPropsRef = useRef<CustomerlySettings>(settingsProps);
  userPropsRef.current = pickUserProps(settingsProps);

  const { userId, email, emailHash } = settingsProps;
  const identityProps = JSON.stringify([userId, email, emailHash]);
  const lastIdentityPropsRef = useRef(identityProps);

  useEffect(() => {
    if (lastIdentityPropsRef.current === identityProps) {
      return;
    }

    lastIdentityPropsRef.current = identityProps;
    const newSettings = getInternalSettings(userPropsRef.current);

    if (!isIdentified(newSettings)) {
      if (isIdentified(settingsRef.current)) {
        logout();
      }
    } else if (isAnotherIdentity(settingsRef.current, newSettings)) {
      startNewSession(mergeSettings(clearIdentity(settingsRef.current), newSettings));
    } else {
      update(newSettings);
    }
  }, [identityProps, logout, settingsRef, startNewSession, update]);

  return { sessionRef, update, logout };
};
