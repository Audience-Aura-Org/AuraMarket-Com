import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Chip, Notice, PlainHeader, PlainList, PlainPage, PlainRow, PlainSection, PrimaryButton, QuietButton, StatusDot } from './index';

afterEach(cleanup);

it('PrimaryButton uses theme variables and shows busy state', () => {
  render(<PrimaryButton loading>Book</PrimaryButton>);
  const button = screen.getByRole('button', { name: /Book/ });
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(button.className).toContain('bg-[var(--text-primary)]');
  expect(button.className).not.toMatch(/bg-(black|white)\b/);
});

it('PlainRow keeps the value visible next to long text', () => {
  render(<PlainList><PlainRow title={'x'.repeat(200)} value="1,500 XAF" /></PlainList>);
  const title = screen.getByText('x'.repeat(200));
  expect(title.className).toContain('truncate');
  expect(title.className).toContain('min-w-0');
  expect(screen.getByText('1,500 XAF').className).toContain('shrink-0');
});

it('PlainRow with href renders a link, with onClick a button', () => {
  render(<PlainList><PlainRow href="/x" title="Wallet" /><PlainRow onClick={() => {}} title="Edit" /></PlainList>);
  expect(screen.getByRole('link', { name: /Wallet/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Edit/ })).toBeTruthy();
});

it('Chip sets the right state attribute per role', () => {
  render(<><Chip role="tab" selected onClick={() => {}}>Open</Chip><Chip role="radio" selected={false} onClick={() => {}}>Small</Chip><Chip selected onClick={() => {}}>Now</Chip></>);
  expect(screen.getByRole('tab', { name: 'Open' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('radio', { name: 'Small' }).getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('button', { name: 'Now' }).getAttribute('aria-pressed')).toBe('true');
});

it('PlainSection labels itself', () => {
  render(<PlainSection label="Courier" labelId="c"><p>x</p></PlainSection>);
  expect(screen.getByRole('region', { name: 'Courier' })).toBeTruthy();
});

it('Notice error is an alert', () => {
  render(<Notice tone="error">Payment failed</Notice>);
  expect(screen.getByRole('alert').textContent).toContain('Payment failed');
});

it('no part uses banned decoration', () => {
  const { container } = render(
    <PlainPage wide>
      <PlainHeader title="Deliveries" subtitle="Hi" backHref="/" backLabel="Back" actions={<QuietButton>Refresh</QuietButton>} />
      <PlainSection label="List" labelId="l">
        <PlainList><PlainRow leading={<StatusDot tone="green" />} title="A" sub="B" value="C" chevron href="/a" /></PlainList>
      </PlainSection>
      <Chip selected onClick={() => {}}>X</Chip>
      <Notice>Info</Notice>
      <PrimaryButton>Go</PrimaryButton>
    </PlainPage>,
  );
  expect(container.innerHTML).not.toMatch(/shadow-|gradient|backdrop-blur|uppercase/);
});

it('grey surfaces keep a hairline edge so they show in dark mode, where both backgrounds match', () => {
  render(<><QuietButton>Older</QuietButton><Chip selected={false} onClick={() => {}}>Small</Chip><Notice>Info</Notice></>);
  expect(screen.getByRole('button', { name: 'Older' }).className).toContain('border-[var(--glass-border)]');
  expect(screen.getByRole('button', { name: 'Small' }).className).toContain('border-[var(--glass-border)]');
  expect(screen.getByText('Info').className).toContain('border-[var(--glass-border)]');
});

it('no part uses dark: colours, which follow the phone instead of the app theme', () => {
  const { container } = render(<><Notice tone="error">Failed</Notice><Notice>Info</Notice><PrimaryButton>Go</PrimaryButton></>);
  expect(container.innerHTML).not.toContain('dark:');
});

it('linked rows use one width rule, not two that fight', () => {
  render(<PlainList><PlainRow href="/w" title="Wallet" /><PlainRow title="Plain" /></PlainList>);
  const link = screen.getByRole('link', { name: /Wallet/ }).className.split(' ');
  expect(link).toContain('w-[calc(100%+1rem)]');
  expect(link).not.toContain('w-full');
  expect(screen.getByText('Plain').closest('div.flex').className.split(' ')).toContain('w-full');
});
