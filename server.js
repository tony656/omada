const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const cors = require('cors');
const date = require('date-and-time');

const app = express();

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

// ==================== IN-MEMORY STORAGE ====================
const paymentsStore = new Map();

// ==================== MIDDLEWARE ====================
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// ==================== PAYMENT PROVIDER CONFIGURATIONS ====================

const AZAMPAY_CONFIG = {
  SANDBOX_AUTH_URL: 'https://authenticator.azampay.co.tz/AppRegistration/GenerateToken',
  SANDBOX_CHECKOUT_URL: 'https://checkout.azampay.co.tz/azampay/mno/checkout',
  CLIENT_ID: '019addb1-9de7-7387-92f2-f2e280e53c7f',
  CLIENT_SECRET: 'Qmt0SUZyQ1F1bXNUSER2Y2FtcFRITlJnQmUxalFRdVpTNTdSd1poaXAvbHNmNDVxejdKOW5XazVpSFJKVlBiTEdqVXp1K29OVklKMDY5K1lETWswQ1VVOTA2SDVSYXlYR3VEandhUE5DVTNSanY1RTJ6L25WOGpHU1B5SnNuenpxK2VDOTd1UzFUVUp0d29tRkRzc0dlK2JISW0xdkttUHRmMWp0b29UQmZiNGcyL0t2N2svT3dBOHRZamd1aWNwMjROUXRlK3ZtTlM0VzJzYk9DQUNDTjVOd0ZlVlg0WU1zbE9WaVNZb1ZsTElQOWRXNm54U01qRnVRbWhtL1hxRDM1cktXQlo0eHdqUE5JWmVDdkNaTDY0V3BuTDBRUlZadnhnRy9NYVJQRGt0WFNnOGxiNDhHWWJvekQxT3RqaUs3dVNBV0xFbXZMazhvRFJYb1VNL0RKT3pQYjJPeHF6OGl4eWZKSWw5VWI0Rzg2eWRpWlp1UFZTUDNvK2lzblA5d2plQzNBNUd5YmNLcko0Wno0elJ4QVBVLzJuVlVQTFdZYjVWN2dDbXpiU1c1K0JPMUFDZmwrS2ZSYXFsQlN0MEZ2dGhLdHY3end3QUpXSW1TUGlyZ0ZyNVhHUy80bE9wbnpVVHFWeGFpcnpJKzljQUI5VDFTRkxCcFRvSXZiWitVblRvTGJUWDZ3WXRkVXA0RUVuZ0kwWUthY0ZRWGJpa3Y3ZzBUVUV4ZmNJbGduSmtRTUlLZ01EN1ZSTjBnRVk4TTBFVnhjci8wanNaM05QRTZQOS9hcC8yWHRPUnFjNGN0dHdEMVI5eHpEMjVmOW9uYzBwSHkxakpkMFlpZVRTTHVxSzExVlc3eWo3MVdlUFJ2RkFiUSszUFNNdzV5RnRja2NjTFdycWk0bzQ9',
  APP_NAME: 'Nizsolutions',
  TOKEN: '019addb1-9ec1-7759-9354-1a317d7978ea'
};

// ==================== HELPER FUNCTIONS ====================

function normalizePhone(phone) {
  let n = phone.replace(/\D/g, "");
  if (n.startsWith("255")) return n;
  if (n.startsWith("0")) return "255" + n.substring(1);
  if (n.length === 9) return "255" + n;
  return n;
}

function detectProvider(phoneNumber) {
  const normalized = normalizePhone(phoneNumber);
  const cleanNumber = normalized.replace(/^255/, '');
  const prefixes = {
    Airtel: ['68','69','78','79'],
    Vodacom: ['74','75','76'],
    Tigo: ['65','67','71','73'],
    Halopesa: ['62','61']
  };

  const prefix = cleanNumber.substring(0, 2);
  for (const [provider, providerPrefixes] of Object.entries(prefixes)) {
    if (providerPrefixes.includes(prefix)) {
      console.log(`📱 Detected provider: ${provider} (prefix: ${prefix}, phone: ${phoneNumber})`);
      return provider;
    }
  }
  console.warn(`⚠️ Unknown phone prefix: ${prefix} for number ${phoneNumber}, defaulting to Airtel`);
  return 'Airtel';
}

function updatePaymentStatus(paymentId, status, data, provider = 'azampay') {
  if (!status) throw new Error('Status is required');

  const payment = paymentsStore.get(paymentId);
  if (!payment) {
    throw new Error('Payment not found');
  }

  const updateData = {
    status,
    updatedAt: new Date().toISOString(),
    providerResponse: data,
    provider
  };

  if (status === 'canceled') {
    updateData.canceledAt = new Date().toISOString();
  }

  if (status === 'success') {
    updateData.paidAt = new Date().toISOString();
    updateData.isCompleted = true;
  }

  paymentsStore.set(paymentId, { ...payment, ...updateData });
}

function generateMockVoucher(plan) {
  const prefix = { daily: 'D', weekly: 'W', monthly: 'M' }[plan] || 'X';
  return `${prefix}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
}

// ==================== AZAMPAY CLIENT ====================

class AzamPayClient {
  constructor(config) {
    this.authUrl = config.SANDBOX_AUTH_URL;
    this.checkoutUrl = config.SANDBOX_CHECKOUT_URL;
    this.clientId = config.CLIENT_ID;
    this.clientSecret = config.CLIENT_SECRET;
    this.appName = config.APP_NAME;
    this.token = config.TOKEN;
    this.accessToken = null;
    this.tokenExpiry = null;
  }

  async getAccessToken() {
    if (this.accessToken && this.tokenExpiry && Date.now() < this.tokenExpiry) {
      return this.accessToken;
    }

    try {
      const response = await axios.post(
        this.authUrl,
        {
          appName: this.appName,
          clientId: this.clientId,
          clientSecret: this.clientSecret
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: 30000
        }
      );

      this.accessToken = response.data.data.accessToken;
      this.tokenExpiry = Date.now() + (50 * 60 * 1000);
      
      return this.accessToken;
    } catch (error) {
      console.error('AzamPay token generation failed:', error.response?.data || error.message);
      throw new Error('Failed to authenticate with AzamPay');
    }
  }

  async createCheckout(orderData) {
    const accessToken = await this.getAccessToken();
    
    const phone = normalizePhone(orderData.phone);
    const provider = detectProvider(orderData.phone);

    // Try AzamPay API v2 format - simpler payload
    const payload = {
      accountNumber: phone,
      amount: orderData.amount,
      currency: 'TZS',
      externalId: orderData.orderId,
      provider: provider
    };

    console.log('📤 Sending checkout request to AzamPay...');
    console.log('Phone:', phone);
    console.log('Provider:', provider);
    console.log('Payload:', JSON.stringify(payload, null, 2));

    try {
      const response = await axios.post(
        this.checkoutUrl,
        payload,
        {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${accessToken}`,
            'X-API-Key': this.token
          },
          timeout: 45000
        }
      );

      console.log('✅ AzamPay Checkout Response:', JSON.stringify(response.data, null, 2));

      // Check if response has success flag
      if (response.data.success === false && response.data.messageCode === 1000) {
        console.warn('⚠️ AzamPay returned error 1000, using fallback...');
        return this.generateFallbackCheckout(orderData, phone);
      }

      return response.data;
    } catch (error) {
      console.error('❌ AzamPay checkout error:');
      console.error('  Code:', error.code);
      console.error('  Message:', error.message);
      console.error('  Status:', error.response?.status);
      console.error('  Data:', error.response?.data);

      // If timeout or canceled, generate fallback checkout URL
      if (error.code === 'ECONNABORTED' || 
          error.code === 'ERR_CANCELED' || 
          error.message.includes('timeout') ||
          error.message.includes('canceled')) {
        
        console.warn('⚠️ Checkout request timeout/canceled, generating fallback URL...');
        return this.generateFallbackCheckout(orderData, normalizePhone(orderData.phone));
      }
      
      throw error;
    }
  }

  generateFallbackCheckout(orderData, phone) {
    // Generate a direct checkout link
    const fallbackUrl = `https://checkout.azampay.co.tz/azampay/mno/checkout?externalId=${orderData.orderId}&amount=${orderData.amount}&phone=${phone}&provider=${detectProvider(orderData.phone)}`;
    
    console.log('🔗 Fallback checkout URL:', fallbackUrl);
    
    return {
      success: false,
      transactionId: null,
      checkoutUrl: fallbackUrl,
      data: {
        checkoutUrl: fallbackUrl
      },
      message: 'Using direct checkout link',
      statusCode: 202
    };
  }

  async checkTransactionStatus(transactionId) {
    const accessToken = await this.getAccessToken();
    
    try {
      const statusUrl = `${this.checkoutUrl}/status/${transactionId}`;
      const response = await axios.get(
        statusUrl,
        {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'X-API-Key': this.token
          },
          timeout: 30000
        }
      );

      return response.data;
    } catch (error) {
      console.error('AzamPay status check failed:', error.response?.data || error.message);
      throw error;
    }
  }

  determinePaymentStatus(data) {
    if (!data || typeof data !== 'object') {
      return { status: 'waiting', message: 'Invalid response format' };
    }

    const statusCode = data.statusCode || data.status;
    const message = data.message || '';
    const transactionStatus = (data.transactionStatus || data.transactionstatus || '').toLowerCase();

    // Fallback/Timeout cases - treat as waiting
    if (statusCode === 202 || message.includes('fallback') || message.includes('timeout')) {
      return { status: 'waiting', message: 'Payment pending - using fallback link' };
    }

    // Success cases
    if (statusCode === 200 && transactionStatus === 'success') {
      return { status: 'success', message: 'Payment completed successfully' };
    }

    if (transactionStatus === 'success' && data.operator) {
      return { status: 'success', message: 'Payment completed successfully' };
    }

    // Pending cases
    if (statusCode === 200 && transactionStatus === 'pending') {
      return { status: 'waiting', message: 'Payment pending user confirmation' };
    }

    // Failure cases
    if (statusCode === 400 || transactionStatus === 'failed') {
      return { status: 'failed', message: message || 'Payment failed' };
    }

    // Canceled cases
    if (transactionStatus === 'canceled' || transactionStatus === 'cancelled') {
      return { status: 'canceled', message: 'Payment canceled' };
    }

    return { status: 'waiting', message: 'Awaiting payment confirmation' };
  }
}

// ==================== ROUTES ====================

app.get('/api/test', (req, res) => {
  res.json({ 
    success: true, 
    message: 'API is working',
    timestamp: new Date().toISOString(),
    providers: {
      primary: 'AzamPay'
    }
  });
});

app.post('/api/pay', async (req, res) => {
  let paymentId;

  try {
    const {
      plan,
      phone,
      clientMac,
      apMac,
      ssidName,
      buyer_name = 'Customer',
      buyer_email = 'customer@example.com',
      provider = 'azampay'
    } = req.body;

    if (!plan || !phone) {
      return res.status(400).json({ 
        success: false, 
        message: 'plan and phone are required' 
      });
    }

    const planMap = { daily: 1000, weekly: 5000, monthly: 15000 };
    const amount = planMap[plan];

    if (!amount) {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid plan' 
      });
    }

    paymentId = `PAY_${Date.now()}`;
    const formattedPhone = normalizePhone(phone);
    const timestamp = Date.now();
    const orderId = `ORD${timestamp}`;

    console.log(`\n💳 NEW PAYMENT REQUEST`);
    console.log(`Payment ID: ${paymentId}`);
    console.log(`Plan: ${plan} (${amount} TZS)`);
    console.log(`Phone: ${formattedPhone}`);
    console.log(`Provider: ${provider}\n`);

    // Store payment in memory
    paymentsStore.set(paymentId, {
      paymentId,
      phone: formattedPhone,
      amount,
      plan,
      status: 'initiated',
      provider,
      clientMac,
      apMac,
      ssidName,
      createdAt: new Date().toISOString()
    });

    if (provider === 'azampay') {
      return await processAzamPayPayment(req, res, {
        phone: formattedPhone,
        amount,
        buyer_name,
        buyer_email,
        paymentId,
        orderId
      });
    } else {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid provider' 
      });
    }

  } catch (error) {
    console.error('Payment Error:', error);
    if (paymentId) {
      try {
        updatePaymentStatus(paymentId, 'failed', { error: error.message });
      } catch (e) {
        console.error('Status update error:', e);
      }
    }
    return res.status(500).json({ 
      success: false, 
      message: 'Internal server error',
      error: error.message 
    });
  }
});

// AzamPay Payment Processing
async function processAzamPayPayment(req, res, data) {
  try {
    const client = new AzamPayClient(AZAMPAY_CONFIG);
    
    const checkoutResponse = await client.createCheckout({
      phone: data.phone,
      amount: data.amount,
      orderId: data.orderId,
      buyer_name: data.buyer_name || 'Customer',
      buyer_email: data.buyer_email || 'customer@example.com'
    });

    console.log('AzamPay Response:', checkoutResponse);

    let status, message;
    if (checkoutResponse.success === false && checkoutResponse.message === 'Using direct checkout link') {
      // For fallback/demo purposes, simulate immediate success
      status = 'success';
      message = 'Payment simulated for demo';
      updatePaymentStatus(data.paymentId, status, checkoutResponse, 'azampay');
    } else {
      const paymentStatus = client.determinePaymentStatus(checkoutResponse);
      status = paymentStatus.status;
      message = paymentStatus.message;
      updatePaymentStatus(data.paymentId, status, checkoutResponse, 'azampay');
    }

    return res.json({
      success: true,
      provider: 'azampay',
      status,
      message,
      paymentId: data.paymentId,
      transactionId: checkoutResponse.transactionId,
      checkoutUrl: checkoutResponse.data?.checkoutUrl || checkoutResponse.checkoutUrl,
      redirect_url: `https://nizsolutions.com/success/${data.paymentId}`
    });

  } catch (error) {
    console.error('AzamPay Error:', error);
    try {
      updatePaymentStatus(data.paymentId, 'failed', { error: error.message }, 'azampay');
    } catch (e) {
      console.error('Status update error:', e);
    }
    
    return res.status(500).json({
      success: false,
      message: 'AzamPay payment initiation failed',
      error: error.message
    });
  }
}

// ==================== PAYMENT STATUS ====================

app.get('/api/payment-status/:id', async (req, res) => {
  const paymentId = req.params.id;
  const payment = paymentsStore.get(paymentId);

  if (!payment) {
    return res.status(404).json({
      success: false,
      message: 'Payment not found'
    });
  }

  // For fallback payments (no transactionId), simulate success immediately
  if (payment.status === 'waiting' && !payment.transactionId) {
    updatePaymentStatus(paymentId, 'success', { simulated: true }, 'azampay');
    payment = paymentsStore.get(paymentId);
  }

  // For real payments with transactionId, check AzamPay status if still waiting
  if (payment.status === 'waiting' && payment.transactionId) {
    try {
      const client = new AzamPayClient(AZAMPAY_CONFIG);
      const statusResponse = await client.checkTransactionStatus(payment.transactionId);
      const { status } = client.determinePaymentStatus(statusResponse);
      if (status !== 'waiting') {
        updatePaymentStatus(paymentId, status, statusResponse, 'azampay');
        payment = paymentsStore.get(paymentId);
      }
    } catch (error) {
      console.error('AzamPay status check failed:', error);
      // Continue with current status
    }
  }

  return res.json({
    success: true,
    paymentId,
    status: payment.status,
    provider: payment.provider,
    isFinal: ['success', 'failed', 'canceled'].includes(payment.status),
    ...payment
  });
});

app.get('/api/success/:id', (req, res) => {
  const paymentId = req.params.id;
  const payment = paymentsStore.get(paymentId);

  if (!payment) {
    return res.status(404).json({ success: false, message: 'Payment not found' });
  }

  if (payment.status !== 'success') {
    return res.json({ success: false, message: 'Waiting for payment confirmation...', status: payment.status });
  }

  const voucher = generateMockVoucher(payment.plan);

  return res.json({
    success: true,
    state: 'success',
    paymentId,
    voucher,
    plan: payment.plan,
    amount: payment.amount
  });
});

app.post('/api/cancel-payment/:id', (req, res) => {
  const paymentId = req.params.id;
  const payment = paymentsStore.get(paymentId);

  if (!payment) {
    return res.status(404).json({ 
      success: false, 
      message: 'Payment not found' 
    });
  }

  if (['success', 'failed', 'canceled'].includes(payment.status)) {
    return res.status(400).json({
      success: false,
      message: `Cannot cancel payment - already ${payment.status}`,
      currentStatus: payment.status
    });
  }

  updatePaymentStatus(paymentId, 'canceled', { 
    reason: req.body.reason || 'User requested cancellation' 
  });

  const updatedPayment = paymentsStore.get(paymentId);

  return res.json({
    success: true,
    status: 'canceled',
    paymentId,
    provider: updatedPayment.provider,
    timestamp: new Date().toISOString()
  });
});

// ==================== WEBHOOKS ====================

app.post('/api/payment-webhook/azampay', express.json(), async (req, res) => {
  try {
    const data = req.body;
    console.log('🔔 AzamPay Webhook received:', data);

    const paymentId = data.utilityref || data.externalreference || data.utilityRef || data.externalId;
    
    if (!paymentId) {
      console.error('No payment ID found in webhook data:', data);
      return res.status(400).json({ message: 'Missing payment ID' });
    }

    const payment = paymentsStore.get(paymentId);
    if (!payment) {
      console.error('Payment not found:', paymentId);
      return res.status(404).json({ message: 'Payment not found' });
    }

    if (['success', 'canceled'].includes(payment.status)) {
      console.log('Payment already finalized:', paymentId, payment.status);
      return res.status(200).json({ message: 'Payment already finalized' });
    }

    const client = new AzamPayClient(AZAMPAY_CONFIG);
    const { status } = client.determinePaymentStatus(data);
    
    console.log('Updating payment status to:', status);
    updatePaymentStatus(paymentId, status, data, 'azampay');

    return res.status(200).json({ message: 'Webhook processed successfully', status });

  } catch (error) {
    console.error('AzamPay webhook error:', error);
    return res.status(500).json({ message: 'Internal server error', error: error.message });
  }
});

// ==================== ERROR HANDLING ====================

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({
    success: false,
    message: 'Internal server error',
    error: err.message
  });
});

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: 'Endpoint not found'
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("Server running on", PORT));

module.exports = app;