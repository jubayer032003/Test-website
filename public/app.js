const byId = id => document.getElementById(id);
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const orderDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const money = cents => currency.format(cents / 100);
const catalog = new Map();
const categories = {
  1: ['drinkware', 'Drinkware'], 2: ['desk', 'Desk'], 3: ['carry', 'Carry'],
  4: ['drinkware', 'Drinkware'], 5: ['desk', 'Desk'], 6: ['carry', 'Carry'],
};
const cartDrawer = byId('cart');
let category = 'all';
let submitting = false;
let checkoutAvailable = false;
let lastOrder = null;
let toastTimer;
let cart = new Map();

try {
  const saved = JSON.parse(localStorage.getItem('demoshop.cart') || '[]');
  if (Array.isArray(saved)) {
    cart = new Map(saved.filter(line => Array.isArray(line) && Number.isSafeInteger(line[0]) &&
      line[0] > 0 && Number.isInteger(line[1]) && line[1] > 0 && line[1] <= 99));
  }
} catch {
  // The current tab can still use an in-memory cart.
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, className, label) {
  const node = element('button', text, className);
  node.type = 'button';
  if (label) node.setAttribute('aria-label', label);
  node.addEventListener('click', action);
  return node;
}

function message(id, text, failed = false) {
  const node = byId(id);
  node.textContent = text;
  node.classList.toggle('error', failed);
}

function announce(text) {
  const toast = byId('toast');
  clearTimeout(toastTimer);
  toast.textContent = text;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
}

async function api(path, body) {
  const response = await fetch(path, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : {});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || 'Request failed.');
  return result.data;
}

function saveCart() {
  try {
    localStorage.setItem('demoshop.cart', JSON.stringify([...cart]));
  } catch {
    // Continue in memory when browser storage is unavailable.
  }
  renderCart();
}

function addToCart(product) {
  const quantity = cart.get(product.id) || 0;
  if (quantity >= Math.min(99, product.stock)) {
    announce('Available quantity for ' + product.name + ' reached.');
    return;
  }
  cart.set(product.id, quantity + 1);
  lastOrder = null;
  message('cart-status', '');
  saveCart();
  announce(product.name + ' added to your cart.');
}

function renderProducts() {
  const search = byId('search').value.trim().toLowerCase();
  const sort = byId('sort').value;
  const visible = [...catalog.values()].filter(product => {
    const [kind, label] = categories[product.id] || ['', ''];
    return (category === 'all' || category === kind) &&
      (product.name + ' ' + product.description + ' ' + label).toLowerCase().includes(search);
  });
  if (sort !== 'featured') {
    visible.sort((first, second) => (first.priceCents - second.priceCents) * (sort === 'price-asc' ? 1 : -1));
  }
  byId('product-count').textContent = visible.length + (visible.length === 1 ? ' product' : ' products');
  byId('catalog-feedback').hidden = !!visible.length;
  byId('reset-filters').hidden = !!visible.length;
  byId('retry-products').hidden = true;
  message('catalog-status', visible.length ? '' : 'No products match your search.');

  byId('products').replaceChildren(...visible.map(product => {
    const card = element('article', undefined, 'card product-card');
    const photo = element('div', undefined, 'product-photo');
    photo.dataset.productImage = product.id;
    photo.setAttribute('aria-hidden', 'true');
    const content = element('div', undefined, 'product-content');
    const header = element('div', undefined, 'product-heading');
    header.append(element('h3', product.name), element('strong', money(product.priceCents)));
    const meta = element('div', undefined, 'product-meta');
    meta.append(element('span', categories[product.id]?.[1] || 'Collection'),
      element('span', 'Product #' + product.id, 'muted'));
    const actions = element('div', undefined, 'product-actions');
    const stock = element('span', product.stock ? product.stock + ' in stock' : 'Sold out', 'stock');
    const add = button(product.stock ? 'Add to cart' : 'Sold out', () => addToCart(product),
      'secondary', 'Add ' + product.name + ' to cart');
    add.dataset.addProduct = product.id;
    add.disabled = submitting || !product.stock;
    actions.append(stock, add);
    content.append(meta, header, element('p', product.description, 'product-description'), actions);
    card.append(photo, content);
    return card;
  }));
}

function changeQuantity(id, quantity, control) {
  cart.set(id, quantity);
  lastOrder = null;
  message('cart-status', '');
  saveCart();
  const row = byId('cart-items').querySelector('[data-cart-product="' + id + '"]');
  if (control) (row?.querySelector('[data-step="' + control + '"]:not(:disabled)') || row?.querySelector('input'))?.focus();
}

function cartLine(id, quantity) {
  const product = catalog.get(id);
  const name = product?.name || 'Product #' + id;
  const maximum = Math.min(product?.stock ?? 99, 99);
  const row = element('div', undefined, 'cart-row');
  row.dataset.cartProduct = id;
  const photo = element('div', undefined, 'cart-photo product-photo');
  photo.dataset.productImage = id;
  photo.setAttribute('aria-hidden', 'true');
  const content = element('div', undefined, 'cart-line-copy');
  content.append(element('strong', name), element('span', product ? money(product.priceCents) + ' each' : 'Price unavailable', 'meta'));
  const stepper = element('div', undefined, 'stepper');
  const decrease = button('−', () => changeQuantity(id, quantity - 1, 'down'), 'secondary', 'Decrease quantity for ' + name);
  decrease.dataset.step = 'down';
  decrease.disabled = submitting || quantity <= 1;
  const increase = button('+', () => changeQuantity(id, quantity + 1, 'up'), 'secondary', 'Increase quantity for ' + name);
  increase.dataset.step = 'up';
  increase.disabled = submitting || quantity >= maximum;
  const input = element('input');
  input.type = 'number';
  input.min = '1';
  input.max = String(Math.max(1, maximum));
  input.value = String(quantity);
  input.required = true;
  input.disabled = submitting;
  input.setAttribute('aria-label', 'Quantity for ' + name);
  input.addEventListener('change', () => {
    if (input.reportValidity()) changeQuantity(id, input.valueAsNumber);
    else input.value = String(quantity);
  });
  stepper.append(decrease, input, increase);
  const remove = button('Remove', () => {
    cart.delete(id);
    lastOrder = null;
    message('cart-status', '');
    saveCart();
    (byId('cart-items').querySelector('button:not(:disabled)') || byId('close-cart')).focus();
  }, 'text-button', 'Remove ' + name);
  remove.disabled = submitting;
  const actions = element('div', undefined, 'cart-line-actions');
  actions.append(stepper, remove);
  content.append(actions);
  row.append(photo, content);
  if (product) row.append(element('strong', money(product.priceCents * quantity), 'line-total'));
  return row;
}

function renderCart() {
  const items = byId('cart-items');
  const rows = [...cart].map(([id, quantity]) => cartLine(id, quantity));
  items.replaceChildren(...(rows.length ? rows : [element('p', 'Your cart is empty. Add something from the collection to get started.', 'empty-cart')]));
  const count = [...cart.values()].reduce((sum, quantity) => sum + quantity, 0);
  const canPrice = [...cart.keys()].every(id => catalog.has(id));
  const total = [...cart].reduce((sum, [id, quantity]) => sum + (catalog.get(id)?.priceCents || 0) * quantity, 0);
  byId('cart-count').textContent = count;
  byId('open-cart').setAttribute('aria-label', 'Cart, ' + count + (count === 1 ? ' item' : ' items'));
  byId('cart-total').textContent = canPrice ? money(total) : 'Unavailable';
  byId('checkout').disabled = submitting || !cart.size || !checkoutAvailable || !canPrice;
  byId('clear').disabled = submitting || !cart.size;
  byId('view-order').hidden = lastOrder === null;
  for (const add of document.querySelectorAll('[data-add-product]')) {
    add.disabled = submitting || !catalog.get(Number(add.dataset.addProduct))?.stock;
  }
}

async function loadProducts() {
  byId('retry-products').disabled = true;
  try {
    const products = await api('/api/products');
    catalog.clear();
    for (const product of products) catalog.set(product.id, product);
    renderProducts();
    renderCart();
  } catch (error) {
    byId('catalog-feedback').hidden = false;
    byId('retry-products').hidden = false;
    message('catalog-status', error.message, true);
  } finally {
    byId('retry-products').disabled = false;
  }
}

async function loadHealth() {
  try {
    const health = await api('/health');
    checkoutAvailable = health.checkoutAvailable;
    byId('preview-notice').hidden = checkoutAvailable;
    byId('fault-notice').hidden = !health.faultsActive;
    byId('fault-notice').textContent = health.faultsActive ? 'Development faults are active. Some requests may be slow or fail.' : '';
    byId('local-tools').hidden = !health.settingsAvailable;
    byId('developer-link').hidden = !health.faultsAvailable;
    renderCart();
  } catch {
    // Product loading and checkout retain their independent server error feedback.
    checkoutAvailable = true;
    renderCart();
  }
}

async function openOrder(id) {
  try {
    const order = await api('/api/orders/' + id);
    const lines = element('ul', undefined, 'order-items');
    for (const item of order.items) {
      const line = element('li');
      line.append(element('span', item.quantity + ' × ' + item.name), element('strong', money(item.quantity * item.unitPriceCents)));
      lines.append(line);
    }
    const panel = byId('order-detail');
    panel.replaceChildren(element('h3', 'Order #' + id), lines, element('strong', 'Total ' + money(order.totalCents)));
    panel.hidden = false;
    panel.focus();
  } catch (error) {
    message('order-status', error.message, true);
  }
}

async function loadOrders() {
  byId('refresh-orders').disabled = true;
  try {
    const orders = await api('/api/orders');
    byId('order-list').replaceChildren(...orders.map(order => {
      const row = element('li');
      const summary = element('div');
      summary.append(element('strong', 'Order #' + order.id), element('span', orderDate.format(new Date(order.createdAt)), 'meta'));
      row.append(summary, element('strong', money(order.totalCents)), button('View details', () => openOrder(order.id), 'secondary', 'View order #' + order.id));
      return row;
    }));
    message('order-status', orders.length ? '' : 'No orders yet. Completed orders will appear here.');
  } catch (error) {
    message('order-status', error.message, true);
  } finally {
    byId('refresh-orders').disabled = false;
  }
}

function selectCategory(value) {
  category = value;
  for (const filter of document.querySelectorAll('[data-category]')) {
    filter.setAttribute('aria-pressed', String(filter.dataset.category === value));
  }
  if (catalog.size) renderProducts();
}

byId('categories').addEventListener('click', event => {
  const filter = event.target.closest('button[data-category]');
  if (filter) selectCategory(filter.dataset.category);
});
byId('reset-filters').addEventListener('click', () => {
  byId('search').value = '';
  byId('sort').value = 'featured';
  selectCategory('all');
  byId('search').focus();
});
byId('sort').addEventListener('change', () => { if (catalog.size) renderProducts(); });
byId('search').addEventListener('input', () => { if (catalog.size) renderProducts(); });
byId('retry-products').addEventListener('click', loadProducts);

byId('open-cart').addEventListener('click', () => {
  if (cartDrawer.open) return;
  if (!checkoutAvailable && cart.size) message('cart-status', 'Checkout is currently unavailable.');
  cartDrawer.showModal();
});
byId('close-cart').addEventListener('click', () => cartDrawer.close());
cartDrawer.addEventListener('click', event => {
  if (event.target !== cartDrawer) return;
  const bounds = cartDrawer.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right) cartDrawer.close();
});

byId('clear').addEventListener('click', () => {
  cart.clear();
  lastOrder = null;
  saveCart();
  message('cart-status', 'Cart cleared.');
  byId('close-cart').focus();
});

byId('checkout').addEventListener('click', async () => {
  submitting = true;
  lastOrder = null;
  renderCart();
  message('cart-status', 'Placing your order…');
  try {
    const items = [...cart].map(([productId, quantity]) => ({ productId, quantity }));
    const order = await api('/api/checkout', { items });
    cart.clear();
    lastOrder = order.id;
    saveCart();
    message('cart-status', 'Order #' + order.id + ' placed.');
    byId('view-order').focus();
    await Promise.all([loadProducts(), loadOrders()]);
  } catch (error) {
    message('cart-status', error.message, true);
  } finally {
    submitting = false;
    renderCart();
    if (!lastOrder) byId('checkout').focus();
  }
});

byId('view-order').addEventListener('click', () => {
  if (lastOrder === null) return;
  cartDrawer.close();
  openOrder(lastOrder);
});
byId('refresh-orders').addEventListener('click', loadOrders);

renderCart();
loadProducts();
loadOrders();
loadHealth();
