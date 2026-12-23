import { InternalCustomerlySettings } from "../../typings/customerly-settings";
import { clearIdentity, isAnotherIdentity, isDifferentUser, isIdentified, mergeSettings } from "../identity";

const userA: InternalCustomerlySettings = {
  app_id: "APP",
  user_id: "A",
  email: "a@example.com",
  email_hash: "hash-a",
  name: "Alice",
  attributes: { plan: "pro" },
  company: { company_id: "1", name: "Acme" },
  events: [{ name: "signup" }],
  force_lead: true,
  accentColor: "#ff0000",
};

describe("isIdentified", () => {
  it("needs a user id or an email", () => {
    expect(isIdentified(userA)).toBe(true);
    expect(isIdentified({ app_id: "APP", email: "a@example.com" })).toBe(true);
    expect(isIdentified({ app_id: "APP", name: "Alice" })).toBe(false);
    expect(isIdentified({ app_id: "APP", user_id: "" })).toBe(false);
  });
});

describe("isDifferentUser", () => {
  it.each<[string, Partial<InternalCustomerlySettings>, boolean]>([
    ["another user id", { user_id: "B" }, true],
    ["another user id with the same email", { user_id: "B", email: "a@example.com" }, true],
    ["another email without a user id", { email: "b@example.com" }, true],
    ["the same user id with a new email", { user_id: "A", email: "new@example.com" }, false],
    ["the same email with other case and spaces", { email: " A@Example.com " }, false],
    ["no identity", { accentColor: "#000000" }, false],
  ])("compares %s", (_, next, expected) => {
    expect(isDifferentUser(userA, { app_id: "APP", ...next })).toBe(expected);
  });

  it("does not see an anonymous visitor who logs in as another user", () => {
    expect(isDifferentUser({ app_id: "APP" }, userA)).toBe(false);
  });
});

describe("isAnotherIdentity", () => {
  const onlyId = { app_id: "APP", user_id: "A" };
  const onlyEmail = { app_id: "APP", email: "b@example.com" };

  it("sees users with no identifier in common as different", () => {
    expect(isAnotherIdentity(onlyId, onlyEmail)).toBe(true);
    expect(isAnotherIdentity(onlyEmail, onlyId)).toBe(true);
  });

  it("follows the rule of isDifferentUser when they have one", () => {
    expect(isAnotherIdentity(userA, onlyId)).toBe(false);
    expect(isAnotherIdentity(userA, onlyEmail)).toBe(true);
  });

  it("does not see an anonymous visitor as another user", () => {
    expect(isAnotherIdentity({ app_id: "APP" }, onlyId)).toBe(false);
    expect(isAnotherIdentity(onlyId, { app_id: "APP" })).toBe(false);
  });
});

describe("clearIdentity", () => {
  it("keeps only the settings that do not belong to the user", () => {
    expect(clearIdentity(userA)).toEqual({ app_id: "APP", force_lead: true, accentColor: "#ff0000" });
  });
});

describe("mergeSettings", () => {
  it("drops everything about the previous user when the user changes", () => {
    expect(mergeSettings(userA, { app_id: "APP", user_id: "B", email: undefined })).toEqual({
      app_id: "APP",
      user_id: "B",
      force_lead: true,
      accentColor: "#ff0000",
    });
  });

  it("keeps the fields that an update of the same user omits", () => {
    expect(mergeSettings(userA, { app_id: "APP", user_id: undefined, name: "Alicia" })).toEqual({
      ...userA,
      name: "Alicia",
    });
  });

  it("keeps the hash when the email only differs in case", () => {
    expect(mergeSettings(userA, { app_id: "APP", email: "A@example.com" }).email_hash).toBe("hash-a");
  });

  it("drops the hash of an email that changed", () => {
    const merged = mergeSettings(userA, { app_id: "APP", user_id: "A", email: "new@example.com" });
    expect(merged).toEqual({ ...userA, email: "new@example.com", email_hash: undefined });
  });
});
