const mongoose = require('mongoose');

const businessSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  googlePlaceId: {
    type: String,
    required: true
  },
  name: {
    type: String,
    required: true
  },
  address: {
    street: String,
    city: String,
    state: String,
    zipCode: String,
    country: String,
    formatted: String
  },
  phone: String,
  website: String,
  category: String,
  description: String,
  hours: [{
    day: String,
    open: String,
    close: String,
    isClosed: Boolean
  }],
  photos: [String],
  
  // Google My Business data
  gmbData: {
    accountId: String,
    locationId: String,
    isVerified: Boolean,
    isPublished: Boolean,
    visibility: String // PUBLIC, UNLISTED, etc.
  },
  
  // Analytics data
  analytics: {
    totalReviews: { type: Number, default: 0 },
    averageRating: { type: Number, default: 0 },
    responseRate: { type: Number, default: 0 },
    monthlyViews: { type: Number, default: 0 },
    phoneCallClicks: { type: Number, default: 0 },
    websiteClicks: { type: Number, default: 0 },
    directionClicks: { type: Number, default: 0 },
    
    // Trend data (last 12 months)
    trends: {
      reviews: [{ month: String, count: Number }],
      rating: [{ month: String, average: Number }],
      views: [{ month: String, count: Number }]
    }
  },
  
  // AI settings for this business
  aiSettings: {
    responseStyle: {
      type: String,
      enum: ['professional', 'friendly', 'casual', 'formal'],
      default: 'professional'
    },
    autoRespondEnabled: { type: Boolean, default: false },
    responseDelayMinutes: { type: Number, default: 30 },
    onlyRespondToRatingBelow: { type: Number, default: 4.0 },
    customPrompts: {
      positive: String, // Custom prompt for positive reviews
      negative: String, // Custom prompt for negative reviews
      neutral: String   // Custom prompt for neutral reviews
    },
    includeBusinessInfo: { type: Boolean, default: true },
    signatureMessage: String
  },
  
  // Monitoring settings
  monitoring: {
    isActive: { type: Boolean, default: true },
    lastChecked: Date,
    checkFrequency: { type: Number, default: 60 }, // minutes
    newReviewNotifications: { type: Boolean, default: true }
  },
  
  // Performance metrics
  performance: {
    totalResponsesGenerated: { type: Number, default: 0 },
    totalAutoResponses: { type: Number, default: 0 },
    averageResponseTime: { type: Number, default: 0 }, // minutes
    lastOptimized: Date
  },
  
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Indexes for performance
businessSchema.index({ userId: 1 });
businessSchema.index({ googlePlaceId: 1 });
businessSchema.index({ 'monitoring.isActive': 1, 'monitoring.lastChecked': 1 });

// Calculate response rate
businessSchema.methods.calculateResponseRate = function() {
  // This would be calculated based on actual review responses
  // Implementation depends on review tracking
  return 0;
};

// Update analytics
businessSchema.methods.updateAnalytics = async function(newData) {
  Object.assign(this.analytics, newData);
  this.updatedAt = Date.now();
  return this.save();
};

businessSchema.pre('save', function(next) {
  this.updatedAt = Date.now();
  next();
});

module.exports = mongoose.model('Business', businessSchema);