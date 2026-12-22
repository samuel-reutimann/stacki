import type { CanvasTextTarget } from '../../../shared/properties/canvasText';
import type { CanvasTextOverlayEvent } from '../../../shared/properties/canvasTextOverlay';

export function createCanvasTextOverlay(options: { readonly target: (key: string) => CanvasTextTarget | undefined }) {
  let indicator: HTMLDivElement | undefined;
  const clear = () => {
    indicator?.remove();
    indicator = undefined;
  };
  return {
    // Only the marker goes. The frame's editor stays open: a rebuilt catalog is somebody's save, and closing the editor
    // for it threw away what the person was typing. The frame moves its editor to the next catalog, or says the words
    // are not saved (frameTextSession.ts).
    close: clear,
    receive: (message: CanvasTextOverlayEvent) => {
      clear();
      if (message.type === 'avb:text-inactive') {
        return;
      }
      const target = options.target(message.key);
      if (!target) {
        return;
      }
      const containerElement = document.createElement('div');
      containerElement.id = 'stacki-canvas-text-editor';
      containerElement.hidden = true;
      if (message.blocks) {
        containerElement.dataset['blocks'] = '';
      }
      if (target.label.startsWith('Shared')) {
        containerElement.dataset['shared'] = target.label.startsWith('Shared CMS') ? 'cms' : 'variable';
      }
      // A state marker colors the existing outline without adding a second editor.
      document.body.append(containerElement);
      indicator = containerElement;
    },
  };
}
