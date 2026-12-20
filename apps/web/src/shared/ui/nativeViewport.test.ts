import { afterEach, expect, it, vi } from 'vitest';
import { trackNativeViewport } from './nativeViewport';

afterEach(() => vi.unstubAllGlobals());

function openKeyboard() {
  const styles = new Map<string, string>();
  const classes = new Map<string, boolean>();
  const visual = Object.assign(new EventTarget(), { scale: 1, height: 844, offsetTop: 0 });
  const win = Object.assign(new EventTarget(), { innerWidth: 360, innerHeight: 844, visualViewport: visual });
  class Field {
    matches() { return true; }
    getBoundingClientRect() { return { top: 30, bottom: 100 }; }
    scrollIntoView = vi.fn();
  }
  const doc = Object.assign(new EventTarget(), {
    documentElement: {
      style: { setProperty: styles.set.bind(styles) },
      classList: { toggle: classes.set.bind(classes) },
    },
    activeElement: new Field(),
  });
  vi.stubGlobal('HTMLElement', Field);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0; });
  const keyboard = trackNativeViewport();
  doc.dispatchEvent(new Event('focusin'));
  return {
    keyboard, visual, classes,
    resize(width: number, height: number) {
      win.innerWidth = width;
      win.innerHeight = visual.height = height;
      win.dispatchEvent(new Event('resize'));
    },
    inset: () => styles.get('--pl-keyboard-inset'),
    available: () => styles.get('--pl-visible-height'),
  };
}

it.each(['keyboard', 'layout'])('accounts for resized layout once when %s arrives first', first => {
  const { keyboard, resize, classes, inset, available } = openKeyboard();
  if (first === 'keyboard') {
    keyboard.set(314);
    expect(inset()).toBe('314px');
  }
  resize(360, 530);
  keyboard.set(314);
  expect(inset()).toBe('0px');
  expect(available()).toBe('530px');
  resize(844, 195);
  keyboard.set(165);
  expect(available()).toBe('195px');
  expect(classes.get('pl-short-viewport')).toBe(true);
  resize(465, 180);
  keyboard.set(165);
  expect(available()).toBe('180px');
  keyboard.set(0);
  resize(465, 345);
  resize(465, 180);
  keyboard.set(165);
  expect(inset()).toBe('0px');
});

it('uses the visual viewport without a keyboard callback and follows its offset', () => {
  const { keyboard, visual, inset, available } = openKeyboard();
  visual.height = 530;
  visual.dispatchEvent(new Event('resize'));
  expect(inset()).toBe('314px');
  keyboard.set(314);
  visual.offsetTop = 22;
  visual.dispatchEvent(new Event('scroll'));
  expect(inset()).toBe('292px');
  expect(available()).toBe('530px');
  keyboard.set(0);
  visual.height = 844;
  visual.offsetTop = 0;
  visual.dispatchEvent(new Event('resize'));
  expect(inset()).toBe('0px');
  expect(available()).toBe('844px');
});

it('does not treat a newly split layout as a full-height baseline during focus', () => {
  const { keyboard, resize, available } = openKeyboard();
  resize(460, 184);
  resize(460, 184);
  keyboard.set(170);
  expect(available()).toBe('184px');
  keyboard.set(0);
  resize(460, 354);
  keyboard.set(170);
  expect(available()).toBe('184px');
});
