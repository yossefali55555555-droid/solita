import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ImagePicker } from './ImagePicker.jsx';

beforeAll(() => {
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
});

afterEach(cleanup);

const png = (name = 'image.png') => new File(['x'], name, { type: 'image/png' });
const txt = () => new File(['x'], 'a.txt', { type: 'text/plain' });

function Harness() {
  const [files, setFiles] = useState([]);
  return (
    <ImagePicker files={files} onChange={setFiles}>
      <textarea aria-label="text" />
    </ImagePicker>
  );
}
const count = () => screen.getByText(/إرفاق صور/).textContent;

describe('ImagePicker', () => {
  it('takes a pasted screenshot from the text box, and leaves a text paste alone', () => {
    render(<Harness />);
    const box = screen.getByLabelText('text');
    expect(fireEvent.paste(box, { clipboardData: { files: [txt()] } })).toBe(true); // not prevented
    expect(count()).toContain('(0/3)');
    expect(fireEvent.paste(box, { clipboardData: { files: [png()] } })).toBe(false); // handled
    expect(count()).toContain('(1/3)');
  });

  it('takes dropped images and ignores other files', () => {
    render(<Harness />);
    const zone = screen.getByLabelText('text').closest('.picker-zone');
    fireEvent.drop(zone, { dataTransfer: { files: [png('a.png'), txt(), png('b.png')] } });
    expect(count()).toContain('(2/3)');
  });

  it('stops at three and says so instead of dropping a picture silently', () => {
    render(<Harness />);
    const box = screen.getByLabelText('text');
    for (let i = 0; i < 3; i += 1) fireEvent.paste(box, { clipboardData: { files: [png()] } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.paste(box, { clipboardData: { files: [png()] } });
    expect(count()).toContain('(3/3)');
    expect(screen.getByRole('alert').textContent).toContain('3 صور');
    fireEvent.click(screen.getAllByLabelText('إزالة الصورة')[0]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
