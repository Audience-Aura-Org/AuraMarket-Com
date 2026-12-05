import OrderConfirmationPageClient from './OrderConfirmationPageClient';

export function generateStaticParams() {
  return [{ id: '__placeholder__' }];
}

export default function OrderConfirmationPage() {
  return <OrderConfirmationPageClient />;
}
