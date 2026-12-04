const byId = id => document.getElementById(id);
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = cents => currency.format(cents / 100);
const products = new Map();
let submitting = false;
let cart = new Map();

try {
  const saved = JSON.parse(localStorage.getItem('demoshop.cart') || '[]');
  if (Array.isArray(saved)) {
    cart = new Map(saved.filter(entry => Array.isArray(entry) && Number.isSafeInteger(entry[0]) &&
      entry[0] > 0 && Number.isInteger(entry[1]) && entry[1] > 0 && entry[1] <= 99));
  }
} catch {
  // A malformed or unavailable browser store starts with an empty cart.
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function message(id, text, failed = false) {
  const node = byId(id);
  node.textContent = text;
  node.classList.toggle('error', failed);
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
    // Keep the cart available in memory for this page.
  }
  renderCart();
}

function renderCart() {
  const parent = byId('cart-items');
  parent.replaceChildren();
  let total = 0;
  for (const [id, quantity] of cart) {
    const product = products.get(id);
    const label = product?.name || 'Product #' + id;
    const row = element('div', undefined, 'cart-row');
    const input = element('input');
    input.type = 'number';
    input.min = '1';
    input.max = String(Math.max(1, Math.min(product?.stock ?? 99, 99)));
    input.value = String(quantity);
    input.disabled = submitting;
    input.setAttribute('aria-label', 'Quantity for ' + label);
    input.addEventListener('change', () => {
      if (!input.reportValidity() || !input.value) {
        input.value = String(quantity);
        return;
      }
      cart.set(id, input.valueAsNumber);
      saveCart();
      message('cart-status', 'Cart updated.');
    });
    const remove = button('Remove', () => {
      cart.delete(id);
      saveCart();
      message('cart-status', label + ' removed.');
    }, 'secondary');
    remove.disabled = submitting;
    row.append(element('span', label), input, remove);
    parent.append(row);
    total += (product?.priceCents || 0) * quantity;
  }
  if (!cart.size) parent.append(element('p', 'Your cart is empty.', 'meta'));
  byId('cart-total').textContent = [...cart.keys()].every(id => products.has(id)) ? money(total) : 'Unavailable';
  byId('checkout').disabled = submitting || !cart.size;
  byId('clear').disabled = submitting || !cart.size;
  document.querySelectorAll('[data-add-product]').forEach(node => {
    node.disabled = submitting || products.get(Number(node.dataset.addProduct)).stock === 0;
  });
}

async function loadProducts() {
  try {
    const result = await api('/api/products');
    products.clear();
    const cards = result.map(product => {
      products.set(product.id, product);
      const card = element('article', undefined, 'card');
      const actions = element('div', undefined, 'actions');
      const add = button('Add to cart', () => {
        const quantity = cart.get(product.id) || 0;
        if (quantity >= Math.min(99, product.stock)) {
          message('cart-status', 'Available quantity for ' + product.name + ' reached.', true);
          return;
        }
        cart.set(product.id, quantity + 1);
        saveCart();
        message('cart-status', product.name + ' added to your cart.');
      });
      add.dataset.addProduct = product.id;
      add.setAttribute('aria-label', 'Add ' + product.name + ' to cart');
      actions.append(element('strong', money(product.priceCents)), add);
      card.append(element('span', 'Product #' + product.id + ' · ' + product.stock + ' in stock', 'meta'),
        element('h3', product.name), element('p', product.description), actions);
      return card;
    });
    byId('products').replaceChildren(...cards);
    message('catalog-status', '');
    renderCart();
  } catch (error) {
    message('catalog-status', error.message, true);
  }
}

async function openOrder(id) {
  try {
    const order = await api('/api/orders/' + id);
    const lines = element('ul');
    for (const item of order.items) {
      lines.append(element('li', item.quantity + ' × ' + item.name + ' · ' + money(item.quantity * item.unitPriceCents)));
    }
    const panel = byId('order-detail');
    panel.replaceChildren(element('h3', 'Order #' + id), lines, element('strong', 'Total ' + money(order.totalCents)));
    panel.hidden = false;
  } catch (error) {
    message('order-status', error.message, true);
  }
}

async function loadOrders() {
  try {
    const orders = await api('/api/orders');
    byId('order-list').replaceChildren(...orders.map(order => {
      const row = element('li');
      row.append(button('Order #' + order.id, () => openOrder(order.id), 'secondary'),
        document.createTextNode(money(order.totalCents) + ' · ' + new Date(order.createdAt).toLocaleString()));
      return row;
    }));
    message('order-status', orders.length ? '' : 'No orders yet.');
  } catch (error) {
    message('order-status', error.message, true);
  }
}

byId('clear').addEventListener('click', () => {
  cart.clear();
  saveCart();
  message('cart-status', 'Cart cleared.');
});

byId('checkout').addEventListener('click', async () => {
  submitting = true;
  renderCart();
  message('cart-status', 'Submitting simulated checkout…');
  try {
    const items = [...cart].map(([productId, quantity]) => ({ productId, quantity }));
    const order = await api('/api/checkout', { items });
    cart.clear();
    saveCart();
    message('cart-status', 'Order #' + order.id + ' placed.');
    await Promise.all([loadProducts(), loadOrders()]);
  } catch (error) {
    message('cart-status', error.message, true);
  } finally {
    submitting = false;
    renderCart();
  }
});

byId('refresh-orders').addEventListener('click', loadOrders);
renderCart();
loadProducts();
loadOrders();
api('/health').then(health => {
  const notice = byId('fault-notice');
  notice.hidden = !health.faultsActive;
  notice.textContent = health.faultsActive ? 'Development faults are active. Some requests may be slow or fail.' : '';
}).catch(() => {});
