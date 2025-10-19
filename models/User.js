const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  password: {
    type: String,
    required: true,
    minlength: 6
  },
  firstName: {
    type: String,
    required: true,
    trim: true
  },
  lastName: {
    type: String,
    required: true,
    trim: true
  },
  company: {
    type: String,
    trim: true
  },
  phone: {
    type: String,
    trim: true
  },
  subscription: {
    plan: {
      type: String,
      enum: ['free', 'starter', 'professional', 'enterprise'],
      default: 'free'
    },
    status: {
      type: String,
      enum: ['active', 'cancelled', 'past_due', 'incomplete'],
      default: 'active'
    },
    stripeCustomerId: String,
    stripeSubscriptionId: String,
    currentPeriodEnd: Date,
    cancelAtPeriodEnd: Boolean
  },
  usage: {
    reviewResponses: {
      used: { type: Number, default: 0 },
      limit: { type: Number, default: 10 } // Free tier limit
    },
    businessAnalytics: {
      used: { type: Number, default: 0 },
      limit: { type: Number, default: 1 }
    }
  },
  settings: {
    autoRespond: { type: Boolean, default: false },
    responseDelay: { type: Number, default: 30 }, // minutes
    reviewThreshold: { type: Number, default: 3.0 }, // Only respond to reviews below this rating
    businessTone: {
      type: String,
      enum: ['professional', 'friendly', 'casual', 'formal'],
      default: 'professional'
    },
    notifications: {
      email: { type: Boolean, default: true },
      newReviews: { type: Boolean, default: true },
      monthlyReport: { type: Boolean, default: true }
    }
  },
  googleAuth: {
    refreshToken: String,
    accessToken: String,
    expiryDate: Date
  },
  isEmailVerified: { type: Boolean, default: false },
  emailVerificationToken: String,
  passwordResetToken: String,
  passwordResetExpires: Date,
  lastLogin: Date,
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Hash password before saving
userSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  
  try {
    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Compare password method
userSchema.methods.comparePassword = async function(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// Update usage limits based on subscription
userSchema.methods.updateUsageLimits = function() {
  const limits = {
    free: { reviewResponses: 10, businessAnalytics: 1 },
    starter: { reviewResponses: 100, businessAnalytics: 5 },
    professional: { reviewResponses: 500, businessAnalytics: 20 },
    enterprise: { reviewResponses: -1, businessAnalytics: -1 } // Unlimited
  };
  
  const planLimits = limits[this.subscription.plan];
  this.usage.reviewResponses.limit = planLimits.reviewResponses;
  this.usage.businessAnalytics.limit = planLimits.businessAnalytics;
};

// Check if user can use a feature
userSchema.methods.canUseFeature = function(feature) {
  if (this.subscription.plan === 'enterprise') return true;
  
  const usage = this.usage[feature];
  return usage.limit === -1 || usage.used < usage.limit;
};

userSchema.pre('save', function(next) {
  this.updatedAt = Date.now();
  next();
});

module.exports = mongoose.model('User', userSchema);