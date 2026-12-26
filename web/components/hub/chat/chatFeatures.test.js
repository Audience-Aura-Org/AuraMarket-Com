import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MessageGestures from './MessageGestures';
import { asChatDocument, canEditMessage, findUnread, formatDuration, groupReactions, toggleReaction } from './chatFeatures';

const id = (n) => String(n).padStart(24, '0');

describe('chat rules', () => {
  it('reacting replaces your reaction, and picking it again removes it', () => {
    const first = toggleReaction([{ user_id: 'b', emoji: '👍' }], 'a', '😂');
    expect(first).toHaveLength(2);
    expect(toggleReaction(first, 'a', '👍').find((r) => r.user_id === 'a').emoji).toBe('👍');
    expect(toggleReaction(first, 'a', '😂')).toEqual([{ user_id: 'b', emoji: '👍' }]);
    expect(groupReactions([{ user_id: 'a', emoji: '👍' }, { user_id: { _id: 'b' }, emoji: '👍' }], 'b')).toEqual([{ emoji: '👍', count: 2, mine: true }]);
  });

  it('edits only your own recent text', () => {
    const msg = { _id: id(1), sender_id: 'me', text: 'Hi', createdAt: new Date() };
    expect(canEditMessage(msg, 'me')).toBe(true);
    expect(canEditMessage(msg, 'you')).toBe(false);
    expect(canEditMessage({ ...msg, createdAt: new Date(Date.now() - 16 * 60000) }, 'me')).toBe(false);
    expect(canEditMessage({ ...msg, forwarded: true }, 'me')).toBe(false);
    expect(canEditMessage({ ...msg, _id: 'opt-1' }, 'me')).toBe(false);
  });

  it('names the file type from the extension when the phone gives none', () => {
    expect(asChatDocument(new File(['x'], 'Bill.PDF', { type: 'application/octet-stream' })).type).toBe('application/pdf');
    expect(asChatDocument(new File(['x'], 'page.html', { type: 'text/html' }))).toBeNull();
  });

  it('finds the first unread message from the other person', () => {
    const messages = [
      { _id: id(1), sender_id: 'you', read_status: true },
      { _id: id(2), sender_id: { _id: 'you' }, read_status: false },
      { _id: id(3), sender_id: 'me', read_status: false },
      { _id: id(4), sender_id: 'you', read_status: false },
    ];
    expect(findUnread(messages, 'you')).toEqual({ messageId: id(2), count: 2 });
    expect(findUnread(messages.slice(0, 1), 'you')).toBeNull();
  });

  it('shows durations like 1:05', () => expect(formatDuration(65.9)).toBe('1:05'));
});

describe('message gestures', () => {
  const at = (x, y) => ({ touches: [{ clientX: x, clientY: y }] });
  let onHold; let onReply; let onClick; let target;
  beforeEach(() => {
    vi.useFakeTimers();
    onHold = vi.fn(); onReply = vi.fn(); onClick = vi.fn();
    render(<MessageGestures onHold={onHold} onReply={onReply}><button onClick={onClick}>bubble</button></MessageGestures>);
    target = screen.getByText('bubble');
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('press and hold opens the menu and does not also tap', () => {
    fireEvent.touchStart(target, at(10, 10));
    vi.advanceTimersByTime(500);
    expect(onHold).toHaveBeenCalledTimes(1);
    fireEvent.touchEnd(target);
    fireEvent.click(target);
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.touchStart(target, at(10, 10));
    fireEvent.touchEnd(target);
    fireEvent.click(target);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a swipe to the right replies; a short one or a scroll does not', () => {
    fireEvent.touchStart(target, at(10, 10));
    fireEvent.touchMove(target, at(100, 14));
    fireEvent.touchEnd(target);
    expect(onReply).toHaveBeenCalledTimes(1);
    fireEvent.touchStart(target, at(10, 10));
    fireEvent.touchMove(target, at(40, 12));
    fireEvent.touchEnd(target);
    fireEvent.touchStart(target, at(10, 10));
    fireEvent.touchMove(target, at(20, 60));
    vi.advanceTimersByTime(500);
    fireEvent.touchEnd(target);
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onHold).not.toHaveBeenCalled();
  });
});
