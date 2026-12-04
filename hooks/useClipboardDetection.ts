import { CommonActions, useNavigation, useNavigationState } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Clipboard from '@react-native-clipboard/clipboard';
import { useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';

import { getClipboardChangeCount } from '../blue_modules/clipboardChangeCount';
import { getLastSeenClipboardHash, readClipboardForDetection, setLastSeenClipboardHash } from '../blue_modules/clipboard';
import { ClipboardPaymentKind, evaluateClipboardOnForeground } from '../blue_modules/clipboardPayment';
import triggerHapticFeedback, { HapticFeedbackTypes } from '../blue_modules/hapticFeedback';
import { DetailViewStackParamList } from '../navigation/DetailViewStackParamList';
import { useStorage } from './context/useStorage';

const CLIPBOARD_DETECTED_ROUTE = 'ClipboardDetected';

type ClipboardOffer = { payload: string; kind: ClipboardPaymentKind; contentHash: string };
type ClipboardUpdate = { offer: ClipboardOffer } | { clear: true };

/** Detects payment data at launch, on clipboard changes, and when the app becomes active. */
const useClipboardDetection = (enabled: boolean) => {
  const { wallets } = useStorage();
  const navigation = useNavigation<NativeStackNavigationProp<DetailViewStackParamList>>();
  const currentRoute = useNavigationState(state => state.routes[state.index]);
  const sheetRoute = useNavigationState(state => state.routes.find(route => route.name === CLIPBOARD_DETECTED_ROUTE));
  const sheetRouteRef = useRef(sheetRoute);
  sheetRouteRef.current = sheetRoute;
  const [pendingOffer, setPendingOffer] = useState<ClipboardUpdate | null>(null);
  const pendingOfferRef = useRef<ClipboardUpdate | null>(null);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const walletsRef = useRef(wallets);
  walletsRef.current = wallets;

  useEffect(() => {
    if (!enabled || wallets.length === 0) return;

    let subscribed = true;
    appStateRef.current = AppState.currentState;
    let readInFlight = false;
    let readRequested = false;
    let changeVersion = 0;
    let pasteBlocked = false;
    let pasteRetryUsed = false;
    let activationRetryUsed = false;
    let lastChangeCount: number | undefined;
    let resumedFromBackground = false;
    let activationVersion = 0;
    const updatePendingOffer = (offer: ClipboardUpdate | null) => {
      pendingOfferRef.current = offer;
      setPendingOffer(offer);
    };
    const isActive = () => appStateRef.current === 'active' || appStateRef.current === 'unknown';

    const readClipboard = async (): Promise<void> => {
      if (!subscribed || !isActive() || readInFlight || !readRequested) return;
      readRequested = false;
      readInFlight = true;
      const readVersion = changeVersion;
      try {
        const count = await getClipboardChangeCount();
        if (!subscribed || !isActive() || readVersion !== changeVersion) return;
        if (count !== undefined) lastChangeCount = count;
        const result = await readClipboardForDetection();
        if (!subscribed || readVersion !== changeVersion) return;
        // Avoid repeatedly triggering the iOS permission prompt after a denied read.
        pasteBlocked = result.pasteBlocked;
        if (!pasteBlocked) {
          pasteRetryUsed = false;
          activationRetryUsed = false;
        }
        if (result.pasteBlocked && isActive() && !pasteRetryUsed) {
          pasteRetryUsed = true;
          readRequested = true;
        }
        if (!isActive() || result.pasteBlocked) return;
        const lastSeenHash = await getLastSeenClipboardHash();
        if (!subscribed || !isActive() || readVersion !== changeVersion) return;
        const sheetOpen = !!sheetRouteRef.current;
        const { offer, nextHash } = evaluateClipboardOnForeground(result.content, lastSeenHash, walletsRef.current, {
          ignoreLastSeen: sheetOpen,
        });
        if (!offer) {
          updatePendingOffer(sheetOpen ? { clear: true } : null);
          if (nextHash !== lastSeenHash) await setLastSeenClipboardHash(nextHash);
          return;
        }
        updatePendingOffer({ offer: { payload: offer.payload, kind: offer.kind, contentHash: nextHash } });
      } finally {
        readInFlight = false;
        if (subscribed && readRequested && isActive()) readClipboard().catch(() => {});
      }
    };

    const requestRead = () => {
      changeVersion += 1;
      updatePendingOffer(null);
      readRequested = true;
      readClipboard().catch(() => {});
    };

    // Some implementations of the clipboard package do not expose native change events.
    // In that case the foreground check remains available.
    let subscription: { remove: () => void } | undefined;
    try {
      subscription = Clipboard.addListener(() => {
        pasteBlocked = false;
        pasteRetryUsed = false;
        activationRetryUsed = false;
        requestRead();
      });
    } catch {
      subscription = undefined;
    }
    const appStateSubscription = AppState.addEventListener('change', nextState => {
      const previousState = appStateRef.current;
      appStateRef.current = nextState;
      const transitionVersion = ++activationVersion;
      if (nextState === 'background') {
        resumedFromBackground = true;
        pasteBlocked = false;
        pasteRetryUsed = false;
        activationRetryUsed = false;
      }
      if (nextState !== 'active' || previousState === 'active') return;
      const fromBackground = resumedFromBackground;
      resumedFromBackground = false;
      // A system paste prompt can itself cause an inactive/active transition.
      // If its read is still in flight, the blocked-result path schedules a single retry.
      if (readInFlight) {
        // A real background can hide clipboard changes even while a read is pending.
        if (fromBackground) requestRead();
        return;
      }
      if (pasteBlocked && !activationRetryUsed) {
        activationRetryUsed = true;
        requestRead();
        return;
      }
      if (readRequested || fromBackground) {
        requestRead();
        return;
      }
      const checkVersion = changeVersion;
      getClipboardChangeCount()
        .then(count => {
          if (!subscribed || !isActive() || transitionVersion !== activationVersion || checkVersion !== changeVersion) return;
          if (count !== undefined && lastChangeCount !== undefined && count !== lastChangeCount) {
            pasteBlocked = false;
            pasteRetryUsed = false;
            activationRetryUsed = false;
            requestRead();
          } else if (!pasteBlocked && (count === undefined || lastChangeCount === undefined)) {
            requestRead();
          }
        })
        .catch(() => {});
    });
    requestRead();
    return () => {
      subscribed = false;
      pendingOfferRef.current = null;
      subscription?.remove();
      appStateSubscription.remove();
    };
  }, [enabled, wallets.length]);

  useEffect(() => {
    if (!enabled || wallets.length === 0 || !pendingOffer || pendingOfferRef.current !== pendingOffer) return;
    if (appStateRef.current !== 'active' && appStateRef.current !== 'unknown') return;
    if ('clear' in pendingOffer && sheetRoute && currentRoute?.key !== sheetRoute.key) return;
    pendingOfferRef.current = null;
    setPendingOffer(null);
    if ('clear' in pendingOffer) {
      if (sheetRoute) navigation.goBack();
      return;
    }
    if (sheetRoute) {
      const existingHash = (sheetRoute.params as ClipboardOffer | undefined)?.contentHash;
      if (existingHash !== pendingOffer.offer.contentHash) {
        navigation.dispatch({ ...CommonActions.setParams(pendingOffer.offer), source: sheetRoute.key });
        if (currentRoute?.key === sheetRoute.key) triggerHapticFeedback(HapticFeedbackTypes.ImpactLight);
      }
      return;
    }
    navigation.navigate(CLIPBOARD_DETECTED_ROUTE, pendingOffer.offer);
    triggerHapticFeedback(HapticFeedbackTypes.ImpactLight);
  }, [enabled, wallets.length, pendingOffer, currentRoute, sheetRoute, navigation]);
};

export default useClipboardDetection;
