import { describe, it, expect } from 'vitest';
import templates from '../../utils/emailTemplates';

const { withNotificationHighlight, notificationSubject, orderNotificationFallback, wrap } = templates;

describe('notification email highlight', () => {
  it('puts the message in the inbox preview and a quoted block, with the sender in bold', () => {
    const { html } = orderNotificationFallback({ title: 'Order #AB12CD34', message: 'Amina: Is size 42 still available?' });
    const out = withNotificationHighlight(html, { message: 'Amina: Is size 42 still available?' });
    expect(out).not.toContain('<!--AURA_PREHEADER-->');
    expect(out).toMatch(/display:none[^>]*>Amina: Is size 42 still available\?/);
    expect(out).toContain('>Amina</p>');
    expect(out).toContain('>Is size 42 still available?</p>');
  });

  it('escapes user content so chat text cannot inject HTML', () => {
    const message = 'Eve: <img src=x onerror=alert(1)> <a href="https://evil">click</a>';
    const out = withNotificationHighlight(orderNotificationFallback({ title: 'Order #1', message }).html, { message });
    expect(out).not.toContain('<img src=x');
    expect(out).not.toContain('<a href="https://evil"');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('does not repeat the message when the template already shows it', () => {
    const message = 'Shipment closed and settled.';
    const html = wrap('t', 'h', `<p>${message}</p>`);
    const out = withNotificationHighlight(html, { message });
    expect(out.split(message).length - 1).toBe(2); // preheader + existing paragraph, no extra block
  });

  it('builds a subject that carries the gist, trimmed to a sensible length', () => {
    expect(notificationSubject('Order #AB12CD34', 'Amina: Is size 42 still available?')).toBe('Amina: Is size 42 still available?');
    expect(notificationSubject('Payment received', 'Payment received')).toBe('Payment received');
    const long = notificationSubject('Order #1', 'x'.repeat(300));
    expect(long.length).toBeLessThanOrEqual(110);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('reference codes stay out of the top of the email', () => {
  const { withoutRefs } = templates;
  it('drops order numbers, tracking codes and transaction references', () => {
    expect(withoutRefs('Order #A1B2C3 is ready for pickup.')).toBe('Your order is ready for pickup.');
    expect(withoutRefs('Your order #A1B2C3 has been confirmed.')).toBe('Your order has been confirmed.');
    expect(withoutRefs('A dispute has been raised for Order #a1b2c3.')).toBe('A dispute has been raised for your order.');
    expect(withoutRefs('Your delivery AURA-7KQ2ZP9M is now In transit.')).toBe('Your delivery is now In transit.');
    expect(withoutRefs('Paul picked up AURA-7KQ2ZP9M.')).toBe('Paul picked up your parcel.');
    expect(withoutRefs('Payment received (Ref: AURA-TX-99AA).')).toBe('Payment received.');
    expect(withoutRefs('Your balance is 25,000 XAF.')).toBe('Your balance is 25,000 XAF.');
  });

  it('subject and highlight carry the message, not the code', () => {
    expect(notificationSubject('Shipment AURA-7KQ2ZP9M', 'Your delivery AURA-7KQ2ZP9M is now In transit.')).toBe('Your delivery is now In transit.');
    expect(notificationSubject('Shipment AURA-7KQ2ZP9M', '')).toBe('Shipment update');
    const message = 'Order #A1B2C3 is ready for pickup.';
    const out = withNotificationHighlight(wrap('t', 'h', '<!--AURA_HIGHLIGHT--><p>Details</p>'), { message });
    expect(out).toContain('Your order is ready for pickup.');
    expect(out).not.toContain('#A1B2C3');
  });
});

describe('Sender name and inbox preview', () => {
  const t = require('../../utils/emailTemplates')
  it('names the sender after what the email is about', () => {
    expect(t.emailCategory({ subject: '762398 is your Auradime verification code' })).toBe('Security')
    expect(t.emailCategory({ category: 'deposit', subject: 'x' })).toBe('Deposits')
    expect(t.emailCategory({ category: 'withdrawal' })).toBe('Withdrawals')
    expect(t.emailCategory({ subject: 'Delivery AURA-K7Q2M9XP — Package on the way' })).toBe('Delivery')
    expect(t.emailCategory({ category: 'order_status' })).toBe('Orders')
    expect(t.emailCategory({ subject: '🎉 Welcome to Auradime' })).toBeNull()
  })
  it('puts the code first in the verification email preview', () => {
    const otp = t.otpEmail({ otp: '762398', email: 'a@x.cm' })
    expect(otp.subject).toBe('762398 is your Auradime verification code')
    expect(otp.text.startsWith('762398 is your verification code')).toBe(true)
    expect(t.preheaderHtml(otp.text)).toContain('762398 is your verification code')
  })
})
