const express = require('express');
const { body, validationResult, query } = require('express-validator');

const Review = require('../models/Review');
const Business = require('../models/Business');
const auth = require('../middleware/auth');
const aiService = require('../services/aiService');
const googleService = require('../services/googleService');

const router = express.Router();

// Get reviews for user's businesses
router.get('/', [
  auth,
  query('businessId').optional().isMongoId(),
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 }),
  query('sentiment').optional().isIn(['positive', 'neutral', 'negative']),
  query('rating').optional().isInt({ min: 1, max: 5 }),
  query('responded').optional().isBoolean(),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const { businessId, page = 1, limit = 20, sentiment, rating, responded } = req.query;

    // Build filter
    const filter = { userId: req.userId };
    
    if (businessId) {
      // Verify user owns this business
      const business = await Business.findOne({ _id: businessId, userId: req.userId });
      if (!business) {
        return res.status(404).json({ error: 'Business not found' });
      }
      filter.businessId = businessId;
    }

    if (sentiment) filter['analysis.sentiment'] = sentiment;
    if (rating) filter.rating = rating;
    if (responded !== undefined) {
      filter['response.status'] = responded === 'true' ? { $ne: 'none' } : 'none';
    }

    // Execute query with pagination
    const skip = (page - 1) * limit;
    const reviews = await Review.find(filter)
      .populate('businessId', 'name category')
      .sort({ publishedTime: -1 })
      .skip(skip)
      .limit(parseInt(limit));

    const total = await Review.countDocuments(filter);

    // Calculate summary stats
    const stats = await Review.aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          totalReviews: { $sum: 1 },
          averageRating: { $avg: '$rating' },
          responseRate: {
            $avg: { $cond: [{ $ne: ['$response.status', 'none'] }, 1, 0] }
          },
          sentimentBreakdown: {
            $push: '$analysis.sentiment'
          }
        }
      }
    ]);

    const summary = stats.length > 0 ? {
      totalReviews: stats[0].totalReviews,
      averageRating: Math.round(stats[0].averageRating * 10) / 10,
      responseRate: Math.round(stats[0].responseRate * 100),
      sentimentBreakdown: stats[0].sentimentBreakdown.reduce((acc, sentiment) => {
        acc[sentiment] = (acc[sentiment] || 0) + 1;
        return acc;
      }, {})
    } : {
      totalReviews: 0,
      averageRating: 0,
      responseRate: 0,
      sentimentBreakdown: {}
    };

    res.json({
      reviews,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      },
      summary
    });

  } catch (error) {
    console.error('Get reviews error:', error);
    res.status(500).json({ error: 'Server error fetching reviews' });
  }
});

// Get single review
router.get('/:reviewId', auth, async (req, res) => {
  try {
    const review = await Review.findOne({
      _id: req.params.reviewId,
      userId: req.userId
    }).populate('businessId', 'name category aiSettings');

    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    res.json({ review });
  } catch (error) {
    console.error('Get review error:', error);
    res.status(500).json({ error: 'Server error fetching review' });
  }
});

// Generate AI response for a review
router.post('/:reviewId/generate-response', [
  auth,
  body('customPrompt').optional().isString().isLength({ max: 500 }),
  body('tone').optional().isIn(['professional', 'friendly', 'casual', 'formal']),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    // Check usage limits
    if (!req.user.canUseFeature('reviewResponses')) {
      return res.status(403).json({ 
        error: 'Usage limit exceeded. Please upgrade your plan.' 
      });
    }

    const review = await Review.findOne({
      _id: req.params.reviewId,
      userId: req.userId
    }).populate('businessId');

    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    if (review.response.status === 'published') {
      return res.status(400).json({ error: 'Review already has a published response' });
    }

    const business = review.businessId;
    
    // Prepare custom settings
    const customSettings = {
      ...business.aiSettings,
      ...(req.body.tone && { responseStyle: req.body.tone }),
      ...(req.body.customPrompt && { 
        customPrompts: { 
          [review.analysis.sentiment]: req.body.customPrompt 
        }
      })
    };

    // Generate AI response
    const aiResponse = await aiService.generateReviewResponse(
      review, 
      business, 
      customSettings
    );

    // Save as draft
    review.response = {
      text: aiResponse.text,
      isAiGenerated: true,
      aiPromptUsed: aiResponse.promptUsed,
      status: 'draft'
    };
    await review.save();

    // Update usage
    req.user.usage.reviewResponses.used += 1;
    await req.user.save();

    res.json({
      message: 'AI response generated successfully',
      response: {
        text: aiResponse.text,
        confidence: aiResponse.confidence
      }
    });

  } catch (error) {
    console.error('Generate response error:', error);
    res.status(500).json({ error: 'Failed to generate AI response' });
  }
});

// Edit response text
router.put('/:reviewId/response', [
  auth,
  body('text').isString().isLength({ min: 10, max: 1000 }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const review = await Review.findOne({
      _id: req.params.reviewId,
      userId: req.userId
    });

    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    if (review.response.status === 'published') {
      return res.status(400).json({ error: 'Cannot edit published response' });
    }

    review.response.text = req.body.text;
    review.response.status = 'draft';
    review.response.isAiGenerated = false; // Mark as manually edited
    await review.save();

    res.json({ 
      message: 'Response updated successfully',
      response: review.response 
    });

  } catch (error) {
    console.error('Update response error:', error);
    res.status(500).json({ error: 'Server error updating response' });
  }
});

// Publish response to Google
router.post('/:reviewId/publish-response', auth, async (req, res) => {
  try {
    const review = await Review.findOne({
      _id: req.params.reviewId,
      userId: req.userId
    }).populate('businessId');

    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    if (!review.response.text) {
      return res.status(400).json({ error: 'No response text to publish' });
    }

    if (review.response.status === 'published') {
      return res.status(400).json({ error: 'Response already published' });
    }

    const business = review.businessId;
    
    // Check if user has Google auth
    if (!req.user.googleAuth?.accessToken) {
      return res.status(400).json({ error: 'Google account not connected' });
    }

    // Post to Google
    await googleService.postReviewResponse(
      business.gmbData.locationId || business.googlePlaceId,
      review.googleReviewId,
      review.response.text,
      req.user.googleAuth.accessToken
    );

    // Update review status
    review.response.status = 'published';
    review.response.publishedTime = new Date();
    await review.save();

    // Update business performance
    business.performance.totalResponsesGenerated += 1;
    await business.save();

    res.json({ 
      message: 'Response published successfully',
      publishedTime: review.response.publishedTime 
    });

  } catch (error) {
    console.error('Publish response error:', error);
    
    // Mark as failed
    const review = await Review.findById(req.params.reviewId);
    if (review) {
      review.response.status = 'failed';
      review.response.errorMessage = error.message;
      await review.save();
    }

    res.status(500).json({ error: 'Failed to publish response to Google' });
  }
});

// Delete response draft
router.delete('/:reviewId/response', auth, async (req, res) => {
  try {
    const review = await Review.findOne({
      _id: req.params.reviewId,
      userId: req.userId
    });

    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    if (review.response.status === 'published') {
      return res.status(400).json({ error: 'Cannot delete published response' });
    }

    review.response = {
      status: 'none'
    };
    await review.save();

    res.json({ message: 'Response draft deleted successfully' });

  } catch (error) {
    console.error('Delete response error:', error);
    res.status(500).json({ error: 'Server error deleting response' });
  }
});

// Flag review for attention
router.post('/:reviewId/flag', [
  auth,
  body('reason').isString().isLength({ min: 1, max: 200 }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const review = await Review.findOne({
      _id: req.params.reviewId,
      userId: req.userId
    });

    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    await review.flagForAttention(req.body.reason);

    res.json({ message: 'Review flagged for attention' });

  } catch (error) {
    console.error('Flag review error:', error);
    res.status(500).json({ error: 'Server error flagging review' });
  }
});

// Mark review as resolved
router.post('/:reviewId/resolve', auth, async (req, res) => {
  try {
    const review = await Review.findOne({
      _id: req.params.reviewId,
      userId: req.userId
    });

    if (!review) {
      return res.status(404).json({ error: 'Review not found' });
    }

    review.flags.isResolved = true;
    review.flags.requiresAttention = false;
    await review.save();

    res.json({ message: 'Review marked as resolved' });

  } catch (error) {
    console.error('Resolve review error:', error);
    res.status(500).json({ error: 'Server error resolving review' });
  }
});

// Get review analytics
router.get('/analytics/summary', auth, async (req, res) => {
  try {
    const { timeRange = '30' } = req.query; // days
    const daysAgo = parseInt(timeRange);
    const startDate = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);

    const pipeline = [
      {
        $match: {
          userId: req.user._id,
          publishedTime: { $gte: startDate }
        }
      },
      {
        $group: {
          _id: null,
          totalReviews: { $sum: 1 },
          averageRating: { $avg: '$rating' },
          totalResponses: {
            $sum: { $cond: [{ $ne: ['$response.status', 'none'] }, 1, 0] }
          },
          aiResponses: {
            $sum: { $cond: ['$response.isAiGenerated', 1, 0] }
          },
          sentimentCounts: {
            $push: '$analysis.sentiment'
          },
          ratingCounts: {
            $push: '$rating'
          }
        }
      }
    ];

    const result = await Review.aggregate(pipeline);
    
    if (result.length === 0) {
      return res.json({
        totalReviews: 0,
        averageRating: 0,
        responseRate: 0,
        aiResponseRate: 0,
        sentimentBreakdown: {},
        ratingBreakdown: {}
      });
    }

    const data = result[0];
    const sentimentBreakdown = data.sentimentCounts.reduce((acc, sentiment) => {
      acc[sentiment] = (acc[sentiment] || 0) + 1;
      return acc;
    }, {});

    const ratingBreakdown = data.ratingCounts.reduce((acc, rating) => {
      acc[rating] = (acc[rating] || 0) + 1;
      return acc;
    }, {});

    res.json({
      totalReviews: data.totalReviews,
      averageRating: Math.round(data.averageRating * 10) / 10,
      responseRate: Math.round((data.totalResponses / data.totalReviews) * 100),
      aiResponseRate: Math.round((data.aiResponses / data.totalReviews) * 100),
      sentimentBreakdown,
      ratingBreakdown,
      timeRange: daysAgo
    });

  } catch (error) {
    console.error('Review analytics error:', error);
    res.status(500).json({ error: 'Server error fetching analytics' });
  }
});

module.exports = router;