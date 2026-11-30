import { describe, expect, it } from 'vitest';
import { MAX_SIDE, fitWithin, imagesFrom } from './imageCompress.js';

describe('fitWithin', () => {
  it('scales the longest side down to 1280 and keeps the ratio', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1280, height: 960 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 960, height: 1280 });
    expect(fitWithin(2560, 2560)).toEqual({ width: MAX_SIDE, height: MAX_SIDE });
  });
  it('never makes a small picture bigger', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1280, 720)).toEqual({ width: 1280, height: 720 });
  });
  it('never returns a zero side', () => {
    expect(fitWithin(100000, 10)).toEqual({ width: 1280, height: 1 });
  });
});

describe('imagesFrom', () => {
  const file = (type) => ({ type, name: 'x' });
  it('keeps only the image files of a paste or a drop', () => {
    expect(imagesFrom({ files: [file('image/png'), file('text/plain'), file('image/jpeg')] })).toHaveLength(2);
    expect(imagesFrom({ files: [] })).toEqual([]);
    expect(imagesFrom(null)).toEqual([]);
    expect(imagesFrom({})).toEqual([]);
  });
});
