import OrderDetailPageClient from './OrderDetailPageClient';

export function generateStaticParams() {
  return [{ id: '__placeholder__' }];
}

export default function OrderDetailPage() {
  return <OrderDetailPageClient />;
}
