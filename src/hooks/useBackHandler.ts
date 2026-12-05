import { useEffect, useRef } from 'react';
import { popOverlay, pushOverlay } from '../lib/navigation.ts';

/**
 * Registers an in-page sheet, modal, submenu, lightbox, or sub-tab with the browser
 * history stack so pressing the device/browser Back button cleanly closes the active UI layer.
 */
export function useBackHandler(overlayId: string, isOpen: boolean, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;

    pushOverlay(overlayId, () => {
      onCloseRef.current();
    });

    return () => {
      popOverlay(overlayId);
    };
  }, [overlayId, isOpen]);
}
