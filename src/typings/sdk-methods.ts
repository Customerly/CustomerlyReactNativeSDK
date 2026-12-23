import { CustomerlyCallbacks } from "./callbacks";
import { CustomerlySettings } from "./customerly-settings";

export type SdkMethods = {
  /**
   * Changes the settings in place. Omitted fields stay unchanged. Another `userId`, or another
   * `email` when either side has no `userId`, starts a new session for that user. A user with no
   * identifier in common with the current one is not recognized as another: call `logout` first.
   */
  update: (settings: CustomerlySettings) => void;
  reset: () => void;
  show: (withoutNavigation?: boolean) => void;
  hide: () => void;
  back: () => void;
  /**
   * Ends the session of the user: closes the chat (`onChatClosed` fires if it was open), forgets
   * their data and reloads the messenger as anonymous. Safe to call at any time.
   */
  logout: () => void;
  registerLead: (email: string, attributes?: Record<string, unknown>) => void;
  showNewMessage: (message: string) => void;
  sendNewMessage: (message: string) => void;
  showBookMeeting: () => void;
  navigateToConversation: (conversationId: number) => void;
  showArticle: (collectionSlugOrArticleId: string | number, articleSlug?: string) => void;
  event: (name: string) => void;
  attribute: (name: string, value: unknown) => void;
  getUnreadMessagesCount: () => Promise<number>;
  getUnreadConversationsCount: () => Promise<number>;
  requestNotificationPermissionIfNeeded: () => Promise<void>;
  setOnChatClosed: (callback: CustomerlyCallbacks["onChatClosed"]) => void;
  setOnChatOpened: (callback: CustomerlyCallbacks["onChatOpened"]) => void;
  setOnHelpCenterArticleOpened: (callback: CustomerlyCallbacks["onHelpCenterArticleOpened"]) => void;
  setOnLeadGenerated: (callback: CustomerlyCallbacks["onLeadGenerated"]) => void;
  setOnMessageRead: (callback: CustomerlyCallbacks["onMessageRead"]) => void;
  setOnMessengerInitialized: (callback: CustomerlyCallbacks["onMessengerInitialized"]) => void;
  setOnMessengerLoadFailed: (callback: CustomerlyCallbacks["onMessengerLoadFailed"]) => void;
  setOnNewConversation: (callback: CustomerlyCallbacks["onNewConversation"]) => void;
  setOnNewMessageReceived: (callback: CustomerlyCallbacks["onNewMessageReceived"]) => void;
  setOnNewConversationReceived: (callback: CustomerlyCallbacks["onNewConversationReceived"]) => void;
  setOnProfilingQuestionAnswered: (callback: CustomerlyCallbacks["onProfilingQuestionAnswered"]) => void;
  setOnProfilingQuestionAsked: (callback: CustomerlyCallbacks["onProfilingQuestionAsked"]) => void;
  setOnRealtimeVideoAnswered: (callback: CustomerlyCallbacks["onRealtimeVideoAnswered"]) => void;
  setOnRealtimeVideoCanceled: (callback: CustomerlyCallbacks["onRealtimeVideoCanceled"]) => void;
  setOnRealtimeVideoReceived: (callback: CustomerlyCallbacks["onRealtimeVideoReceived"]) => void;
  setOnRealtimeVideoRejected: (callback: CustomerlyCallbacks["onRealtimeVideoRejected"]) => void;
  setOnSurveyAnswered: (callback: CustomerlyCallbacks["onSurveyAnswered"]) => void;
  setOnSurveyPresented: (callback: CustomerlyCallbacks["onSurveyPresented"]) => void;
  setOnSurveyRejected: (callback: CustomerlyCallbacks["onSurveyRejected"]) => void;
  removeOnChatClosed: () => void;
  removeOnChatOpened: () => void;
  removeOnHelpCenterArticleOpened: () => void;
  removeOnLeadGenerated: () => void;
  removeOnMessageRead: () => void;
  removeOnMessengerInitialized: () => void;
  removeOnMessengerLoadFailed: () => void;
  removeOnNewConversation: () => void;
  removeOnNewMessageReceived: () => void;
  removeOnNewConversationReceived: () => void;
  removeOnProfilingQuestionAnswered: () => void;
  removeOnProfilingQuestionAsked: () => void;
  removeOnRealtimeVideoAnswered: () => void;
  removeOnRealtimeVideoCanceled: () => void;
  removeOnRealtimeVideoReceived: () => void;
  removeOnRealtimeVideoRejected: () => void;
  removeOnSurveyAnswered: () => void;
  removeOnSurveyPresented: () => void;
  removeOnSurveyRejected: () => void;
  removeAllCallbacks: () => void;
};
