const mongoose = require('mongoose');

const reviewSchema = new mongoose.Schema({
  businessId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Business',
    required: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  
  // Review data from Google
  googleReviewId: {
    type: String,
    required: true,
    unique: true
  },
  
  reviewer: {
    name: String,
    profilePhotoUrl: String,
    isAnonymous: Boolean
  },
  
  rating: {
    type: Number,
    required: true,
    min: 1,
    max: 5
  },
  
  text: String,
  
  publishedTime: {
    type: Date,
    required: true
  },
  
  // AI Analysis
  analysis: {
    sentiment: {
      type: String,
      enum: ['positive', 'neutral', 'negative'],
      required: true
    },
    sentimentScore: {
      type: Number,
      min: -1,
      max: 1
    },
    topics: [String], // ["food quality", "service", "atmosphere"]
    keywords: [String],
    urgency: {
      type: String,
      enum: ['low', 'medium', 'high'],
      default: 'low'
    },
    categories: [String], // ["complaint", "compliment", "suggestion"]
    confidence: Number // AI confidence in analysis
  },
  
  // Response Management
  response: {
    text: String,
    publishedTime: Date,
    isAiGenerated: Boolean,
    aiPromptUsed: String,
    status: {
      type: String,
      enum: ['none', 'draft', 'published', 'failed'],
      default: 'none'
    },
    attempts: { type: Number, default: 0 },
    lastAttempt: Date,
    errorMessage: String
  },
  
  // Automation settings
  automation: {
    shouldAutoRespond: Boolean,
    autoRespondScheduledFor: Date,
    isProcessed: { type: Boolean, default: false },
    processingError: String
  },
  
  // Tracking
  metrics: {
    viewCount: { type: Number, default: 0 },
    helpfulVotes: { type: Number, default: 0 },
    responseViews: { type: Number, default: 0 }
  },
  
  // Flags and status
  flags: {
    isSpam: { type: Boolean, default: false },
    isFake: { type: Boolean, default: false },
    requiresAttention: { type: Boolean, default: false },
    isResolved: { type: Boolean, default: false }
  },
  
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Indexes for performance
reviewSchema.index({ businessId: 1, publishedTime: -1 });
reviewSchema.index({ userId: 1, publishedTime: -1 });
reviewSchema.index({ googleReviewId: 1 });
reviewSchema.index({ 'automation.shouldAutoRespond': 1, 'automation.autoRespondScheduledFor': 1 });
reviewSchema.index({ 'flags.requiresAttention': 1 });
reviewSchema.index({ rating: 1 });
reviewSchema.index({ 'analysis.sentiment': 1 });

// Static method to get reviews needing auto-response
reviewSchema.statics.getNeedingAutoResponse = function() {
  return this.find({
    'automation.shouldAutoRespond': true,
    'automation.autoRespondScheduledFor': { $lte: new Date() },
    'automation.isProcessed': false,
    'response.status': { $nin: ['published', 'failed'] }
  }).populate('businessId userId');
};

// Instance method to mark as needing attention
reviewSchema.methods.flagForAttention = function(reason) {
  this.flags.requiresAttention = true;
  this.flags.attentionReason = reason;
  this.updatedAt = Date.now();
  return this.save();
};

// Instance method to generate AI response
reviewSchema.methods.generateAIResponse = async function() {
  // This will be implemented in the AI service
  // Returns the generated response text
};

// Calculate sentiment from rating if not provided
reviewSchema.pre('save', function(next) {
  if (!this.analysis.sentiment && this.rating) {
    if (this.rating >= 4) {
      this.analysis.sentiment = 'positive';
    } else if (this.rating >= 3) {
      this.analysis.sentiment = 'neutral';
    } else {
      this.analysis.sentiment = 'negative';
    }
  }
  
  this.updatedAt = Date.now();
  next();
});

module.exports = mongoose.model('Review', reviewSchema);