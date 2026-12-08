import { loadDeliveryTimeWindow } from './native-checkout'
import { formatTimeWindow } from '../utils/deliveryTimeWindow'

/**
 * An order's time as the customer sees it in the confirmation email and the PDF:
 * a DELIVERY order shows its window ("8:00 AM - 8:30 AM"), pickup the exact time.
 *
 * Same chain as lib/order-notifications.ts and lib/order/order-pdf.ts: the
 * order's own snapshot (disco_orders.delivery_time_window), else the restaurant's
 * CURRENT setting, else exact. Used by the order drawer's detail route, which
 * used to format order_time alone and so showed "8:00 AM" beside an email and a
 * PDF that said "8:00 AM - 8:30 AM". Display only: the stored time is untouched.
 */
export async function orderTimeLabel(o: {
  order_time: string | null
  order_type: string | null
  delivery_time_window: string | null
  restaurant_reference: string | null
}): Promise<string | null> {
  if (!o.order_time) return null
  const isDelivery = String(o.order_type) === 'DELIVERY'
  const effectiveWindow = o.delivery_time_window
    ?? (isDelivery && o.restaurant_reference ? await loadDeliveryTimeWindow(o.restaurant_reference) : null)
  return formatTimeWindow(String(o.order_time), effectiveWindow, isDelivery)
}
