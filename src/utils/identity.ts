import { CustomerlySettings, InternalCustomerlySettings } from "../typings/customerly-settings";

const IDENTITY_KEYS: readonly string[] = [
  "user_id",
  "email",
  "email_hash",
  "name",
  "attributes",
  "company",
  "events",
] satisfies (keyof InternalCustomerlySettings)[];

/** The props that describe the user. `events` is left out: sending it again would track the events twice. */
export const pickUserProps = ({
  appId,
  userId,
  email,
  emailHash,
  name,
  attributes,
  company,
}: CustomerlySettings): CustomerlySettings => ({ appId, userId, email, emailHash, name, attributes, company });

const normalizeId = (id?: string) => (id ? String(id).trim() : undefined);
const normalizeEmail = (email?: string) => email?.trim().toLowerCase();

export const isIdentified = ({ user_id, email }: InternalCustomerlySettings): boolean => !!user_id || !!email;

/**
 * `user_id` decides alone when both sides have one, then `email`. A field missing on either side is
 * not a conflict, so partial updates and an anonymous visitor who logs in keep their session.
 */
export const isDifferentUser = (current: InternalCustomerlySettings, next: InternalCustomerlySettings): boolean => {
  if (current.user_id && next.user_id) {
    return normalizeId(current.user_id) !== normalizeId(next.user_id);
  }

  if (current.email && next.email) {
    return normalizeEmail(current.email) !== normalizeEmail(next.email);
  }

  return false;
};

/**
 * For a `next` that is the whole identity and not a partial update: two identified users with no
 * identifier in common are different users too.
 */
export const isAnotherIdentity = (current: InternalCustomerlySettings, next: InternalCustomerlySettings): boolean => {
  const isComparable = (!!current.user_id && !!next.user_id) || (!!current.email && !!next.email);
  return isComparable ? isDifferentUser(current, next) : isIdentified(current) && isIdentified(next);
};

export const clearIdentity = (settings: InternalCustomerlySettings): InternalCustomerlySettings =>
  Object.fromEntries(
    Object.entries(settings).filter(([key]) => !IDENTITY_KEYS.includes(key)),
  ) as InternalCustomerlySettings;

const hasNewIdentifier = (current: InternalCustomerlySettings, next: InternalCustomerlySettings): boolean =>
  (!!next.user_id && normalizeId(next.user_id) !== normalizeId(current.user_id)) ||
  (!!next.email && normalizeEmail(next.email) !== normalizeEmail(current.email));

export const mergeSettings = (
  current: InternalCustomerlySettings,
  next: InternalCustomerlySettings,
): InternalCustomerlySettings => ({
  ...(isDifferentUser(current, next) ? clearIdentity(current) : current),
  // The hash signs the identifiers, so it does not outlive them.
  ...(hasNewIdentifier(current, next) && { email_hash: undefined }),
  // An omitted field means "unchanged", as it does for the web messenger.
  ...Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)),
});
