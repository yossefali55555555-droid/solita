import { describe, expect, it } from 'vitest';
import { APPROVALS, approvedText, receivedText, replyText } from './complaintText.js';

describe('what the customer reads about his complaint', () => {
  const c = { kind: 'complaint', number: 'ST-48271', name: 'منى أحمد' };

  it('carries the number, and the 48 hours only for a complaint', () => {
    expect(receivedText(c)).toMatch(/^مرحبًا منى،/);
    expect(receivedText(c)).toContain('48 ساعة');
    const idea = receivedText({ ...c, kind: 'idea', name: '' });
    expect(idea).toContain('ST-48271');
    expect(idea).not.toContain('ساعة');
    expect(replyText(c, 'وصل الطلب')).toContain('شكواكم رقم ST-48271:\nوصل الطلب');
  });

  it('adds the follow-up link only while the page is open', () => {
    const link = 'https://store.example/pages/complaints#n=ST-48271';
    for (const text of [receivedText, (x) => replyText(x, 'وصل الطلب')]) {
      expect(text(c)).not.toContain('للمتابعة');
      expect(text({ ...c, followLink: link })).toContain(`للمتابعة: ${link}\nفريق سوليتا`);
    }
  });

  it('has a sentence for every kind of approval, with the value the administrator gave', () => {
    for (const kind of Object.keys(APPROVALS)) expect(approvedText({ kind, approvedValue: '', code: '' })).toBeTruthy();
    expect(approvedText({ kind: 'discount', approvedValue: '15%', code: 'st30-aaaa' })).toMatch(/15%[\s\S]*st30-aaaa/);
  });
});
