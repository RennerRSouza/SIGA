import {
  getCrashlytics,
  log,
  recordError,
  setAttributes,
  setCrashlyticsCollectionEnabled,
  setUserId,
  type Crashlytics,
} from '@react-native-firebase/crashlytics';

let globalHandlerInstalled = false;

function getInstanceSafe(): Crashlytics | null {
  try {
    return getCrashlytics();
  } catch {
    return null;
  }
}

/**
 * Installs a global JS error handler that forwards uncaught Hermes/JS errors
 * to Firebase Crashlytics before delegating to React Native's default handler.
 */
export function installGlobalCrashlyticsErrorHandler(): void {
  const instance = getInstanceSafe();
  if (instance) {
    setCrashlyticsCollectionEnabled(instance, true).catch(() => {});
  }

  if (globalHandlerInstalled) {
    return;
  }

  const errorUtils = (globalThis as {
    ErrorUtils?: {
      getGlobalHandler?: () => (error: unknown, isFatal?: boolean) => void;
      setGlobalHandler?: (
        handler: (error: unknown, isFatal?: boolean) => void,
      ) => void;
    };
  }).ErrorUtils;

  if (!errorUtils?.getGlobalHandler || !errorUtils?.setGlobalHandler) {
    return;
  }

  const previousHandler = errorUtils.getGlobalHandler();
  errorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    recordCrashlyticsError(
      error,
      isFatal ? 'UncaughtFatalJSError' : 'UncaughtJSError',
    );
    if (previousHandler) {
      previousHandler(error, isFatal);
    }
  });

  globalHandlerInstalled = true;
}

export function logCrashlytics(message: string): void {
  const instance = getInstanceSafe();
  if (!instance) {
    return;
  }
  log(instance, message);
}

export function recordCrashlyticsError(
  error: unknown,
  jsErrorName?: string,
): void {
  const instance = getInstanceSafe();
  if (!instance) {
    return;
  }
  const normalized =
    error instanceof Error ? error : new Error(String(error ?? 'Unknown error'));
  recordError(instance, normalized, jsErrorName);
}

export function setCrashlyticsContext(
  attributes: Record<string, string>,
): void {
  const instance = getInstanceSafe();
  if (!instance) {
    return;
  }
  setAttributes(instance, attributes).catch(() => {});
}

export function setCrashlyticsUserId(userId: string | null): void {
  const instance = getInstanceSafe();
  if (!instance) {
    return;
  }
  setUserId(instance, userId ?? '').catch(() => {});
}
