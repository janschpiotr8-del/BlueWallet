import { TurboModule, TurboModuleRegistry } from 'react-native';

interface ClipboardChangeCountModule extends TurboModule {
  getClipboardChangeCount?: () => Promise<number>;
}

/** Returns pasteboard metadata where supported, without reading its contents. */
export const getClipboardChangeCount = async (): Promise<number | undefined> => {
  try {
    return await TurboModuleRegistry.get<ClipboardChangeCountModule>('EventEmitter')?.getClipboardChangeCount?.();
  } catch {
    return undefined;
  }
};
