import { RefObject, useCallback, useEffect, useMemo, useRef } from "react";
import {
  ANDROID_IMPORTANCE_HIGH,
  AUTHORIZATION_STATUS_AUTHORIZED,
  DEFAULT_NOTIFICATION_CHANNEL_ID,
  DEFAULT_NOTIFICATION_CHANNEL_NAME,
  EVENT_TYPE_ACTION_PRESS,
  EVENT_TYPE_PRESS,
  NOTIFICATION_ANDROID_PRESS_ACTION_ID,
  NOTIFICATION_ID_PREFIX,
} from "../constants/notifications";
import { Customerly } from "../Customerly";
import { InternalCustomerlySettings } from "../typings/customerly-settings";
import { Message } from "../typings/message";
import { InjectedNotification, NotificationsModule } from "../typings/notifications";
import { abstractify } from "../utils/html";
import { generateRandomString } from "../utils/string";

type UseNotificationsProps = {
  notificationsModule?: NotificationsModule;
  notificationChannelId?: string;
  notificationChannelName?: string;
  settingsRef?: RefObject<InternalCustomerlySettings>;
};

type UseNotificationsPayload = {
  sendNotificationForNewMessage: (message: Message) => Promise<void>;
  requestNotificationPermissionIfNeeded: () => Promise<void>;
  cancelNotifications: () => Promise<void>;
};

// Notification data can come back from the OS with its numbers turned into strings.
const isConversationId = (value: unknown): boolean =>
  (typeof value === "number" || typeof value === "string") && Number(value) > 0;

const isMessageText = (value: unknown): boolean => value === undefined || value === null || typeof value === "string";

const getConversationId = ({ id, data }: InjectedNotification): number | undefined => {
  if (typeof data !== "object" || data === null || !("conversationId" in data)) {
    return undefined;
  }

  const isFromMessenger = id?.startsWith(NOTIFICATION_ID_PREFIX) || ("accountId" in data && "message" in data);
  return isFromMessenger && isConversationId(data.conversationId) ? Number(data.conversationId) : undefined;
};

let hasWarnedAboutMissingModule = false;

//Not passing `notificationsModule` is a supported configuration, so it must not throw
const warnAboutMissingModuleOnce = () => {
  if (!__DEV__ || hasWarnedAboutMissingModule) {
    return;
  }

  hasWarnedAboutMissingModule = true;
  console.warn(
    "[Customerly] A message arrived but no `notificationsModule` was passed to CustomerlyProvider, " +
      "so no notification was shown. Pass the default export of `react-native-notify-kit` " +
      "(or `@notifee/react-native` on the legacy architecture) to enable notifications, " +
      "or ignore this warning if your app handles push itself. " +
      "See https://github.com/Customerly/CustomerlyReactNativeSDK#notifications",
  );
};

export const useNotifications = ({
  notificationsModule,
  notificationChannelId = DEFAULT_NOTIFICATION_CHANNEL_ID,
  notificationChannelName = DEFAULT_NOTIFICATION_CHANNEL_NAME,
  settingsRef,
}: UseNotificationsProps = {}): UseNotificationsPayload => {
  const sessionRef = useRef(0);

  const handleNotificationPress = (notification: InjectedNotification) => {
    const conversationId = getConversationId(notification);

    if (conversationId !== undefined) {
      Customerly.navigateToConversation(conversationId);
      Customerly.show(true);
    }
  };

  useEffect(() => {
    if (!notificationsModule) {
      return;
    }

    return notificationsModule.onForegroundEvent(({ type, detail }) => {
      switch (type) {
        case EVENT_TYPE_ACTION_PRESS:
        case EVENT_TYPE_PRESS:
          if (detail.notification) {
            handleNotificationPress(detail.notification);
          }
          break;
      }
    });
  }, [notificationsModule]);

  useEffect(() => {
    if (!notificationsModule) {
      return;
    }

    let cancelled = false;

    (async () => {
      const initialNotification = await notificationsModule.getInitialNotification();

      if (initialNotification && !cancelled) {
        handleNotificationPress(initialNotification.notification);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [notificationsModule]);

  const requestNotificationPermissionIfNeeded = useCallback(async () => {
    await notificationsModule?.requestPermission();
  }, [notificationsModule]);

  const sendNotificationForNewMessage = useCallback(
    async (message: Message) => {
      if (!notificationsModule) {
        warnAboutMissingModuleOnce();
        return;
      }

      if (!isMessageText(message.message) || !isConversationId(message.conversationId)) {
        return;
      }

      const session = sessionRef.current;
      const notificationSetup = settingsRef?.current.getNotificationSetup?.(message) ?? { shouldShow: true };

      if (!notificationSetup?.shouldShow) {
        return;
      }

      const notificationSettings = await notificationsModule.requestPermission();
      if (notificationSettings.authorizationStatus !== AUTHORIZATION_STATUS_AUTHORIZED) {
        return;
      }

      const channelId = await notificationsModule.createChannel({
        id: notificationSetup.notificationChannelId ?? notificationChannelId,
        name: notificationSetup.notificationChannelName ?? notificationChannelName,
        importance: ANDROID_IMPORTANCE_HIGH,
      });

      if (session !== sessionRef.current) {
        return;
      }

      const notificationId = `${NOTIFICATION_ID_PREFIX}${generateRandomString(16)}`;

      await notificationsModule.displayNotification({
        id: notificationId,
        title: notificationSetup.title ?? abstractify(message.message),
        body: notificationSetup.body,
        data: message,
        android: {
          channelId,
          pressAction: { id: NOTIFICATION_ANDROID_PRESS_ACTION_ID },
          importance: ANDROID_IMPORTANCE_HIGH,
        },
      });

      // The user may have logged out while the notification was being posted.
      if (session !== sessionRef.current) {
        await notificationsModule.cancelDisplayedNotification?.(notificationId);
      }
    },
    [notificationChannelId, notificationChannelName, notificationsModule, settingsRef],
  );

  const cancelNotifications = useCallback(async () => {
    sessionRef.current += 1;

    try {
      const notifications = (await notificationsModule?.getDisplayedNotifications?.()) ?? [];

      await Promise.all(
        notifications.map(({ id }) =>
          id?.startsWith(NOTIFICATION_ID_PREFIX) ? notificationsModule?.cancelDisplayedNotification?.(id) : undefined,
        ),
      );
    } catch (error) {
      if (__DEV__) {
        console.warn("[Customerly] Could not remove the notifications of the previous user.", error);
      }
    }
  }, [notificationsModule]);

  return useMemo(
    () => ({ sendNotificationForNewMessage, requestNotificationPermissionIfNeeded, cancelNotifications }),
    [sendNotificationForNewMessage, requestNotificationPermissionIfNeeded, cancelNotifications],
  );
};
