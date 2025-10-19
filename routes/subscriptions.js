const express = require('express');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { body, validationResult } = require('express-validator');

const User = require('../models/User');
const auth = require('../middleware/auth');

const router = express.Router();

// Stripe webhook endpoint (should be before other routes)
router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    switch (event.type) {
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await handleSubscriptionUpdate(event.data.object);
        break;
      
      case 'customer.subscription.deleted':
        await handleSubscriptionCancelled(event.data.object);
        break;
      
      case 'invoice.payment_succeeded':
        await handlePaymentSucceeded(event.data.object);
        break;
      
      case 'invoice.payment_failed':
        await handlePaymentFailed(event.data.object);
        break;
      
      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (error) {
    console.error('Webhook processing error:', error);
    res.status(400).json({ error: 'Webhook processing failed' });
  }
});

// Get current subscription
router.get('/current', auth, async (req, res) => {
  try {
    const user = req.user;
    
    let subscription = null;
    if (user.subscription.stripeSubscriptionId) {
      try {
        subscription = await stripe.subscriptions.retrieve(user.subscription.stripeSubscriptionId);
      } catch (error) {
        console.error('Failed to fetch Stripe subscription:', error);
      }
    }

    res.json({
      subscription: {
        plan: user.subscription.plan,
        status: user.subscription.status,
        currentPeriodEnd: user.subscription.currentPeriodEnd,
        cancelAtPeriodEnd: user.subscription.cancelAtPeriodEnd,
        stripeSubscription: subscription
      },
      usage: user.usage
    });

  } catch (error) {
    console.error('Get subscription error:', error);
    res.status(500).json({ error: 'Failed to get subscription details' });
  }
});

// Create checkout session
router.post('/create-checkout', [
  auth,
  body('priceId').isString(),
  body('successUrl').isURL(),
  body('cancelUrl').isURL(),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const { priceId, successUrl, cancelUrl } = req.body;
    const user = req.user;

    // Create or get Stripe customer
    let customerId = user.subscription.stripeCustomerId;
    
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name: `${user.firstName} ${user.lastName}`,
        metadata: {
          userId: user._id.toString()
        }
      });
      
      customerId = customer.id;
      user.subscription.stripeCustomerId = customerId;
      await user.save();
    }

    // Create checkout session
    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      payment_method_types: ['card'],
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
      mode: 'subscription',
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: {
        userId: user._id.toString()
      },
      subscription_data: {
        metadata: {
          userId: user._id.toString()
        }
      }
    });

    res.json({ 
      sessionId: session.id,
      url: session.url 
    });

  } catch (error) {
    console.error('Create checkout error:', error);
    res.status(500).json({ error: 'Failed to create checkout session' });
  }
});

// Create portal session for subscription management
router.post('/create-portal', auth, async (req, res) => {
  try {
    const user = req.user;
    
    if (!user.subscription.stripeCustomerId) {
      return res.status(400).json({ error: 'No active subscription found' });
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: user.subscription.stripeCustomerId,
      return_url: `${req.headers.origin}/dashboard/settings`,
    });

    res.json({ url: session.url });

  } catch (error) {
    console.error('Create portal error:', error);
    res.status(500).json({ error: 'Failed to create portal session' });
  }
});

// Get available plans and prices
router.get('/plans', async (req, res) => {
  try {
    // In production, you might want to fetch these from Stripe
    const plans = [
      {
        id: 'starter',
        name: 'Starter',
        price: 97,
        priceId: process.env.STRIPE_STARTER_PRICE_ID || 'price_starter',
        features: [
          '1 Business Location',
          '100 AI Responses/month',
          'Review Monitoring',
          'Basic Analytics',
          'Email Support'
        ],
        limits: {
          reviewResponses: 100,
          businessAnalytics: 5,
          businesses: 1
        }
      },
      {
        id: 'professional',
        name: 'Professional',
        price: 297,
        priceId: process.env.STRIPE_PROFESSIONAL_PRICE_ID || 'price_professional',
        features: [
          '5 Business Locations',
          '500 AI Responses/month',
          'Advanced Analytics',
          'Custom Response Templates',
          'Priority Support',
          'API Access'
        ],
        limits: {
          reviewResponses: 500,
          businessAnalytics: 20,
          businesses: 5
        },
        popular: true
      },
      {
        id: 'enterprise',
        name: 'Enterprise',
        price: 997,
        priceId: process.env.STRIPE_ENTERPRISE_PRICE_ID || 'price_enterprise',
        features: [
          'Unlimited Locations',
          'Unlimited AI Responses',
          'White Label Solution',
          'Custom Integrations',
          'Dedicated Account Manager',
          'Advanced Reporting'
        ],
        limits: {
          reviewResponses: -1,
          businessAnalytics: -1,
          businesses: -1
        }
      }
    ];

    res.json({ plans });

  } catch (error) {
    console.error('Get plans error:', error);
    res.status(500).json({ error: 'Failed to get subscription plans' });
  }
});

// Cancel subscription
router.post('/cancel', auth, async (req, res) => {
  try {
    const user = req.user;
    
    if (!user.subscription.stripeSubscriptionId) {
      return res.status(400).json({ error: 'No active subscription found' });
    }

    // Cancel at period end
    const subscription = await stripe.subscriptions.update(
      user.subscription.stripeSubscriptionId,
      {
        cancel_at_period_end: true
      }
    );

    // Update user record
    user.subscription.cancelAtPeriodEnd = true;
    await user.save();

    res.json({ 
      message: 'Subscription will be cancelled at the end of the current period',
      periodEnd: subscription.current_period_end 
    });

  } catch (error) {
    console.error('Cancel subscription error:', error);
    res.status(500).json({ error: 'Failed to cancel subscription' });
  }
});

// Reactivate subscription
router.post('/reactivate', auth, async (req, res) => {
  try {
    const user = req.user;
    
    if (!user.subscription.stripeSubscriptionId) {
      return res.status(400).json({ error: 'No subscription found' });
    }

    // Remove cancellation
    const subscription = await stripe.subscriptions.update(
      user.subscription.stripeSubscriptionId,
      {
        cancel_at_period_end: false
      }
    );

    // Update user record
    user.subscription.cancelAtPeriodEnd = false;
    user.subscription.status = subscription.status;
    await user.save();

    res.json({ 
      message: 'Subscription reactivated successfully',
      status: subscription.status 
    });

  } catch (error) {
    console.error('Reactivate subscription error:', error);
    res.status(500).json({ error: 'Failed to reactivate subscription' });
  }
});

// Get billing history
router.get('/invoices', auth, async (req, res) => {
  try {
    const user = req.user;
    
    if (!user.subscription.stripeCustomerId) {
      return res.json({ invoices: [] });
    }

    const invoices = await stripe.invoices.list({
      customer: user.subscription.stripeCustomerId,
      limit: 12
    });

    const formattedInvoices = invoices.data.map(invoice => ({
      id: invoice.id,
      amount: invoice.total / 100,
      currency: invoice.currency,
      status: invoice.status,
      date: new Date(invoice.created * 1000),
      periodStart: new Date(invoice.period_start * 1000),
      periodEnd: new Date(invoice.period_end * 1000),
      pdfUrl: invoice.invoice_pdf,
      hostedUrl: invoice.hosted_invoice_url
    }));

    res.json({ invoices: formattedInvoices });

  } catch (error) {
    console.error('Get invoices error:', error);
    res.status(500).json({ error: 'Failed to get billing history' });
  }
});

// Webhook handlers
async function handleSubscriptionUpdate(subscription) {
  try {
    const user = await User.findOne({
      'subscription.stripeCustomerId': subscription.customer
    });

    if (!user) {
      console.error('User not found for subscription update:', subscription.customer);
      return;
    }

    // Map Stripe subscription to our plans
    const planMapping = {
      [process.env.STRIPE_STARTER_PRICE_ID]: 'starter',
      [process.env.STRIPE_PROFESSIONAL_PRICE_ID]: 'professional',
      [process.env.STRIPE_ENTERPRISE_PRICE_ID]: 'enterprise'
    };

    const priceId = subscription.items.data[0]?.price?.id;
    const plan = planMapping[priceId] || 'starter';

    user.subscription = {
      ...user.subscription,
      plan,
      status: subscription.status,
      stripeSubscriptionId: subscription.id,
      currentPeriodEnd: new Date(subscription.current_period_end * 1000),
      cancelAtPeriodEnd: subscription.cancel_at_period_end
    };

    // Update usage limits based on new plan
    user.updateUsageLimits();
    
    await user.save();

    console.log(`Subscription updated for user ${user.email}: ${plan}`);
  } catch (error) {
    console.error('Error handling subscription update:', error);
  }
}

async function handleSubscriptionCancelled(subscription) {
  try {
    const user = await User.findOne({
      'subscription.stripeSubscriptionId': subscription.id
    });

    if (!user) {
      console.error('User not found for subscription cancellation:', subscription.id);
      return;
    }

    user.subscription.status = 'cancelled';
    user.subscription.plan = 'free';
    user.updateUsageLimits();
    
    await user.save();

    console.log(`Subscription cancelled for user ${user.email}`);
  } catch (error) {
    console.error('Error handling subscription cancellation:', error);
  }
}

async function handlePaymentSucceeded(invoice) {
  try {
    const user = await User.findOne({
      'subscription.stripeCustomerId': invoice.customer
    });

    if (!user) return;

    // Reset usage counters on successful payment
    user.usage.reviewResponses.used = 0;
    user.usage.businessAnalytics.used = 0;
    
    await user.save();

    console.log(`Payment succeeded for user ${user.email}, usage reset`);
  } catch (error) {
    console.error('Error handling payment success:', error);
  }
}

async function handlePaymentFailed(invoice) {
  try {
    const user = await User.findOne({
      'subscription.stripeCustomerId': invoice.customer
    });

    if (!user) return;

    user.subscription.status = 'past_due';
    await user.save();

    console.log(`Payment failed for user ${user.email}`);
  } catch (error) {
    console.error('Error handling payment failure:', error);
  }
}

module.exports = router;