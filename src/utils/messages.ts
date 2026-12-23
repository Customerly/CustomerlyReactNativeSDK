import { CustomerlyCallbacks } from "../typings/callbacks";
import { Message } from "../typings/message";

// The page is trusted to send the payloads described in `src/typings`.
export type BridgeMessage = {
  type?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any;
  id?: string;
  result?: unknown;
  error?: string;
  token?: string;
};

export type BridgeMessageHandlers = {
  callbacks: CustomerlyCallbacks;
  show: (withoutNavigation?: boolean) => void;
  hide: () => void;
  onInvocationResult: (result: { id: string; result?: unknown; error?: string }) => void;
  onSessionReset: () => void;
  onPageReady: () => void;
  onPageFailed: () => void;
  onNewMessage: (message: Message) => Promise<void>;
};

/**
 * Parses what the page posted. Anything without its token is ignored: the messages the SDK does not
 * own, and those of embedded frames.
 */
export const parseBridgeMessage = (data: string, token: string): BridgeMessage | undefined => {
  // Before parsing, so that a frame that floods the bridge costs little.
  if (!data.includes(token)) {
    return undefined;
  }

  try {
    const message: BridgeMessage | null = JSON.parse(data);
    return message?.token === token ? message : undefined;
  } catch {
    return undefined;
  }
};

/** Runs the SDK's reaction to a message of the page, then the callback of the host app. */
export const dispatchBridgeMessage = async (
  { type, data, id, result, error }: BridgeMessage,
  handlers: BridgeMessageHandlers,
): Promise<void> => {
  const { callbacks } = handlers;

  switch (type) {
    case "jsInvocationResult":
      if (id) {
        handlers.onInvocationResult({ id, result, error });
      }
      break;
    case "sessionReset":
      handlers.onSessionReset();
      break;
    case "onChatClosed":
      handlers.hide();
      callbacks.onChatClosed?.();
      break;
    case "onChatOpened":
      callbacks.onChatOpened?.();
      break;
    case "onHelpCenterArticleOpened":
      if (data) {
        callbacks.onHelpCenterArticleOpened?.(data);
      }
      break;
    case "onLeadGenerated":
      if (data?.email) {
        callbacks.onLeadGenerated?.(data.email);
      }
      break;
    case "onMessageRead":
      if (data) {
        callbacks.onMessageRead?.(data.conversationId, data.conversationMessageId);
      }
      break;
    case "onMessengerInitialized":
      handlers.onPageReady();
      callbacks.onMessengerInitialized?.();
      break;
    case "onMessengerLoadFailed":
      // The first ping failed, but the messenger is up: an update() with a valid identity can recover it.
      handlers.onPageReady();
      callbacks.onMessengerLoadFailed?.(data ?? {});
      break;
    case "onLauncherLoadFailed":
      handlers.onPageFailed();
      callbacks.onMessengerLoadFailed?.({ message: "The messenger could not be downloaded" });
      break;
    case "onNewConversation":
      if (data) {
        callbacks.onNewConversation?.(data.message, data.attachments ?? []);
      }
      break;
    case "onNewMessageReceived":
      if (data) {
        await handlers.onNewMessage(data);
      }
      break;
    case "onNewConversationReceived":
      if (data?.conversationId) {
        callbacks.onNewConversationReceived?.(data.conversationId);
      }
      break;
    case "onProfilingQuestionAnswered":
      if (data) {
        callbacks.onProfilingQuestionAnswered?.(data.attribute, data.value);
      }
      break;
    case "onProfilingQuestionAsked":
      if (data?.attribute) {
        callbacks.onProfilingQuestionAsked?.(data.attribute);
      }
      break;
    case "onRealtimeVideoAnswered":
      if (data) {
        callbacks.onRealtimeVideoAnswered?.(data);
      }
      break;
    case "onRealtimeVideoCanceled":
      callbacks.onRealtimeVideoCanceled?.();
      break;
    case "onRealtimeVideoReceived":
      handlers.show();
      if (data) {
        callbacks.onRealtimeVideoReceived?.(data);
      }
      break;
    case "onRealtimeVideoRejected":
      callbacks.onRealtimeVideoRejected?.();
      break;
    case "onSurveyAnswered":
      callbacks.onSurveyAnswered?.();
      break;
    case "onSurveyPresented":
      handlers.show(true);
      if (data) {
        callbacks.onSurveyPresented?.(data);
      }
      break;
    case "onSurveyRejected":
      callbacks.onSurveyRejected?.();
      break;
  }
};
