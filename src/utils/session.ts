import { InternalCustomerlySettings } from "../typings/customerly-settings";
import { isAnotherIdentity } from "./identity";

type Identity = Pick<InternalCustomerlySettings, "app_id" | "user_id" | "email">;

// Outside the component: a host app may log out and unmount the provider in the same tick, or mount
// it again for another user.
let isResetPending = false;
let lastIdentity: Identity | undefined;

export const isSessionResetPending = (): boolean => isResetPending;

export const requestSessionReset = (): void => {
  isResetPending = true;
};

export const confirmSessionReset = (): void => {
  isResetPending = false;
};

export const rememberIdentity = ({ app_id, user_id, email }: InternalCustomerlySettings): void => {
  lastIdentity = { app_id, user_id, email };
};

/**
 * Called on mount. Tells whether the provider was last used by another user, and in that case asks
 * for a reset. A mount without an identity keeps the stored session, as it does when the app starts.
 */
export const claimSession = (settings: InternalCustomerlySettings): boolean => {
  const isTakenOver = !!lastIdentity && isAnotherIdentity(lastIdentity, settings);

  if (isTakenOver) {
    requestSessionReset();
  }

  rememberIdentity(settings);
  return isTakenOver;
};
