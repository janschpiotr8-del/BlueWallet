import { TurboModuleRegistry } from 'react-native';
import { getClipboardChangeCount } from '../../blue_modules/clipboardChangeCount';

it('returns change metadata when the native module supports it', async () => {
  jest.spyOn(TurboModuleRegistry, 'get').mockReturnValue({ getClipboardChangeCount: async () => 17 } as never);
  await expect(getClipboardChangeCount()).resolves.toBe(17);
});

it('falls back when change metadata is unavailable', async () => {
  jest.spyOn(TurboModuleRegistry, 'get').mockReturnValue(null);
  await expect(getClipboardChangeCount()).resolves.toBeUndefined();
  jest.spyOn(TurboModuleRegistry, 'get').mockReturnValue({
    getClipboardChangeCount: async () => {
      throw new Error('unavailable');
    },
  } as never);
  await expect(getClipboardChangeCount()).resolves.toBeUndefined();
});
