import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
const mocks=vi.hoisted(()=>({user:{_id:'managed-owner',name:'Managed Shop'},get:vi.fn(),patch:vi.fn(),post:vi.fn()}));
vi.mock('@/hooks/useAuth',()=>({useAuthStore:selector=>selector({user:mocks.user})}));
vi.mock('@/services/api',()=>({default:{get:mocks.get,patch:mocks.patch,post:mocks.post}}));
vi.mock('@/services/socket',()=>({default:{on:vi.fn(),off:vi.fn(),emit:vi.fn()}}));
import AccountMessages from './AccountMessages';
import socketService from '@/services/socket';
afterEach(cleanup);
beforeEach(()=>{
 vi.clearAllMocks();mocks.patch.mockResolvedValue({data:{success:true}});mocks.post.mockResolvedValue({data:{success:true}});
 mocks.get.mockImplementation(async path=>({data:{success:true,data:path==='/chat'?{activeChats:[{partner:{_id:'buyer',name:'Buyer'},partnerName:'Buyer',snippet:'Hello',unread_count:1}]}:path.includes('threads')?{threads:[]}:{messages:[{_id:'message',text:'Hello from buyer',sender_id:{_id:'buyer',name:'Buyer'},createdAt:'2026-10-23T10:00:00Z'}],total:1}}}));
});
describe('managed account messages',()=>{
 it('sends on Enter like a normal chat box and keeps Shift+Enter for a new line',async()=>{
  render(<AccountMessages/>);fireEvent.click(await screen.findByRole('button',{name:/Buyer.*Hello/}));
  await screen.findByText('Hello from buyer');
  const draft=screen.getByRole('textbox',{name:'Message as managed account'});
  fireEvent.change(draft,{target:{value:'On my way'}});
  fireEvent.keyDown(draft,{key:'Enter',shiftKey:true});expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.keyDown(draft,{key:'Enter'});
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledWith('/chat',expect.objectContaining({text:'On my way',receiver_id:'buyer'}),expect.any(Object)));
  expect(screen.queryByText(/Sent as/)).toBeNull();
 });
 it('binds requests to the managed account and keeps drafts and idempotency keys on failed sends',async()=>{
  render(<AccountMessages/>);fireEvent.click(await screen.findByRole('button',{name:/Buyer.*Hello/}));
  await screen.findByText('Hello from buyer');
  const draft=screen.getByRole('textbox',{name:'Message as managed account'});fireEvent.change(draft,{target:{value:'Managed reply'}});
  mocks.post.mockRejectedValueOnce({response:{data:{message:'Network unavailable'}}});fireEvent.click(screen.getByRole('button',{name:'Send',exact:true}));
  await screen.findByText('Network unavailable');expect(draft.value).toBe('Managed reply');
  fireEvent.click(screen.getByRole('button',{name:'Send',exact:true}));await waitFor(()=>expect(draft.value).toBe(''));
  expect(mocks.post.mock.calls[0][1].client_id).toBe(mocks.post.mock.calls[1][1].client_id);
  expect(mocks.post.mock.calls[0][1].receiver_id).toBe('buyer');
  for(const [,config] of mocks.get.mock.calls){expect(config.headers['X-Act-As']).toBe('managed-owner');expect(config.__noActAs).toBe(true)}
 });
 it('highlights the product, status reply and quoted message like the main messaging',async()=>{
  mocks.get.mockImplementation(async path=>({data:{success:true,data:path==='/chat'?{activeChats:[{partner:{_id:'buyer',name:'Buyer'},partnerName:'Buyer',snippet:'I want this',unread_count:1}]}:{messages:[
   {_id:'m1',text:'I want this',sender_id:{_id:'buyer'},product_reference:{_id:'p1',name:'Red sneakers',price:15000,images:[{url:'/p.jpg'}]},createdAt:'2026-10-23T10:00:00Z'},
   {_id:'m2',text:'Still available?',sender_id:{_id:'buyer'},metadata:{type:'story_reply',storyType:'text',storyPreview:'New stock today'},createdAt:'2026-10-23T10:01:00Z'},
   {_id:'m3',text:'Yes',sender_id:{_id:'managed-owner'},reply_to:{message_id:'m1',sender_id:'buyer',text:'I want this'},createdAt:'2026-10-23T10:02:00Z'}],total:3}}}));
  render(<AccountMessages/>);fireEvent.click(await screen.findByRole('button',{name:/Buyer.*I want this/}));
  expect(await screen.findByText('Red sneakers')).toBeTruthy();expect(screen.getByText('15,000 XAF')).toBeTruthy();
  expect(screen.getByText('Status reply')).toBeTruthy();expect(screen.getByText('New stock today')).toBeTruthy();
  expect(screen.getAllByText('I want this').length).toBeGreaterThan(1);
 });
 it('shows access errors without substituting the manager personal inbox',async()=>{
  mocks.get.mockRejectedValue({response:{data:{message:'You do not have messages access for this account.'}}});render(<AccountMessages/>);
  await screen.findByRole('alert');expect(screen.queryByRole('textbox',{name:'Message as managed account'})).toBeNull();
  expect(mocks.get.mock.calls[0][1].headers['X-Act-As']).toBe('managed-owner');
 });
 it('exposes order and delivery conversations in the managed workspace',async()=>{
  render(<AccountMessages/>);await screen.findByRole('button',{name:/Buyer.*Hello/});
  fireEvent.click(screen.getByRole('button',{name:'Order chats',exact:true}));await waitFor(()=>expect(mocks.get).toHaveBeenCalledWith('/messages/order-threads/mine',expect.any(Object)));
  fireEvent.click(screen.getByRole('button',{name:'Delivery chats',exact:true}));await waitFor(()=>expect(mocks.get).toHaveBeenCalledWith('/messages/shipment-threads/mine',expect.any(Object)));
 });
 it('consumes notification conversation intent once so Back stays on the inbox',async()=>{
  window.history.replaceState({},'', '/manager/as/managed-owner/messages?partnerId=buyer');
  render(<AccountMessages/>);
  await screen.findByText('Hello from buyer');
  fireEvent.click(screen.getByRole('button',{name:'Back to conversations'}));
  fireEvent.click(screen.getByRole('button',{name:'Refresh',exact:true}));
  await waitFor(()=>expect(screen.queryByRole('textbox',{name:'Message as managed account'})).toBeNull());
  window.history.replaceState({},'', '/');
 });
 it('refreshes the selected account immediately on its socket event and ignores other accounts',async()=>{
  render(<AccountMessages/>);
  await screen.findByRole('button',{name:/Buyer.*Hello/});
  const callback = socketService.on.mock.calls.find(([event])=>event==='managed_message')[1];
  const before=mocks.get.mock.calls.length;
  callback({accountId:'other-account',senderId:'buyer'});
  expect(mocks.get.mock.calls.length).toBe(before);
  callback({accountId:'managed-owner',senderId:'buyer'});
  await waitFor(()=>expect(mocks.get.mock.calls.length).toBeGreaterThan(before));
 });
 it('answers a message with a quote, like the account\'s own chat',async()=>{
  render(<AccountMessages/>);fireEvent.click(await screen.findByRole('button',{name:/Buyer.*Hello/}));
  await screen.findByText('Hello from buyer');
  fireEvent.click(screen.getByRole('button',{name:'Reply'}));
  expect(screen.getByText('Replying to')).toBeTruthy();
  const draft=screen.getByRole('textbox',{name:'Message as managed account'});
  fireEvent.change(draft,{target:{value:'Yes, still available'}});fireEvent.keyDown(draft,{key:'Enter'});
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledWith('/chat',expect.objectContaining({text:'Yes, still available',reply_to:'message'}),expect.any(Object)));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Cancel reply'})).toBeNull());
 });
});
