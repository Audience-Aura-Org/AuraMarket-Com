import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock('@/services/upload', () => ({ uploadService: { uploadSingle: m.upload } }));

import RiderDropoffForm from './RiderDropoffForm';

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const confirm = () => screen.getByRole('button', { name: /Confirm delivery/ });

it('needs a door photo for a P2P delivery and sends it as proof', async () => {
  const onConfirm = vi.fn();
  m.upload.mockResolvedValue({ success: true, data: { url: 'https://cdn.example/door.jpg' } });
  render(<RiderDropoffForm shipment={{ id: 's1', type: 'p2p', cash_to_collect: 0 }} onConfirm={onConfirm} />);
  fireEvent.change(screen.getByLabelText('Delivery note'), { target: { value: 'Handed to Jean' } });
  expect(confirm().disabled).toBe(true);
  await act(async () => { fireEvent.change(screen.getByLabelText('Photo at the door'), { target: { files: [new File(['x'], 'door.jpg', { type: 'image/jpeg' })] } }); });
  expect(confirm().disabled).toBe(false);
  fireEvent.click(confirm());
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ status: 'delivered', note: 'Handed to Jean', proof_image: 'https://cdn.example/door.jpg' }));
});

it('asks why when less cash than due was collected', () => {
  const onConfirm = vi.fn();
  render(<RiderDropoffForm shipment={{ id: 's1', type: 'agency', cash_to_collect: 1500 }} onConfirm={onConfirm} />);
  fireEvent.change(screen.getByLabelText('Delivery note'), { target: { value: 'Handed over' } });
  fireEvent.change(screen.getByLabelText('Cash collected'), { target: { value: '1000' } });
  expect(confirm().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Why less cash?'), { target: { value: 'Customer had only 1000' } });
  fireEvent.click(confirm());
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ cash_collected: 1000, cash_note: 'Customer had only 1000' }));
});

it('does not ask for a photo or a reason when not needed', () => {
  const onConfirm = vi.fn();
  render(<RiderDropoffForm shipment={{ id: 's1', type: 'agency', cash_to_collect: 1500 }} onConfirm={onConfirm} />);
  fireEvent.change(screen.getByLabelText('Delivery note'), { target: { value: 'Handed over' } });
  fireEvent.change(screen.getByLabelText('Cash collected'), { target: { value: '1500' } });
  expect(screen.queryByLabelText('Why less cash?')).toBeNull();
  fireEvent.click(confirm());
  expect(onConfirm).toHaveBeenCalled();
});
