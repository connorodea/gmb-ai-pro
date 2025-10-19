const express = require('express');
const { body, validationResult } = require('express-validator');

const auth = require('../middleware/auth');
const aiService = require('../services/aiService');
const Business = require('../models/Business');
const Review = require('../models/Review');

const router = express.Router();

// Generate review response (standalone)
router.post('/generate-response', [
  auth,
  body('reviewText').isString(),
  body('rating').isInt({ min: 1, max: 5 }),
  body('businessName').isString().isLength({ min: 1 }),
  body('businessCategory').optional().isString(),
  body('tone').optional().isIn(['professional', 'friendly', 'casual', 'formal']),
  body('customPrompt').optional().isString().isLength({ max: 500 }),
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

    const { 
      reviewText, 
      rating, 
      businessName, 
      businessCategory, 
      tone = 'professional',
      customPrompt 
    } = req.body;

    // Create mock review and business objects for AI service
    const mockReview = {
      text: reviewText,
      rating,
      reviewer: { name: 'Customer' },
      analysis: {
        sentiment: rating >= 4 ? 'positive' : rating >= 3 ? 'neutral' : 'negative'
      }
    };

    const mockBusiness = {
      name: businessName,
      category: businessCategory,
      aiSettings: {
        responseStyle: tone,
        includeBusinessInfo: true,
        ...(customPrompt && {
          customPrompts: {
            [mockReview.analysis.sentiment]: customPrompt
          }
        })
      }
    };

    // Generate response
    const aiResponse = await aiService.generateReviewResponse(
      mockReview,
      mockBusiness,
      mockBusiness.aiSettings
    );

    // Update user usage
    req.user.usage.reviewResponses.used += 1;
    await req.user.save();

    res.json({
      message: 'Response generated successfully',
      response: {
        text: aiResponse.text,
        confidence: aiResponse.confidence,
        model: aiResponse.model
      },
      usageRemaining: req.user.usage.reviewResponses.limit - req.user.usage.reviewResponses.used
    });

  } catch (error) {
    console.error('Generate standalone response error:', error);
    res.status(500).json({ error: 'Failed to generate AI response' });
  }
});

// Analyze review sentiment
router.post('/analyze-sentiment', [
  auth,
  body('reviewText').isString(),
  body('rating').optional().isInt({ min: 1, max: 5 }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const { reviewText, rating } = req.body;

    const analysis = await aiService.analyzeReviewSentiment(reviewText, rating);

    res.json({
      message: 'Sentiment analysis completed',
      analysis
    });

  } catch (error) {
    console.error('Sentiment analysis error:', error);
    res.status(500).json({ error: 'Failed to analyze sentiment' });
  }
});

// Generate business optimization tips
router.post('/optimize-business', [
  auth,
  body('businessId').isMongoId(),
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
    if (!req.user.canUseFeature('businessAnalytics')) {
      return res.status(403).json({ 
        error: 'Usage limit exceeded. Please upgrade your plan.' 
      });
    }

    const { businessId } = req.body;

    const business = await Business.findOne({
      _id: businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Get recent reviews
    const recentReviews = await Review.find({ businessId })
      .sort({ publishedTime: -1 })
      .limit(50);

    const optimization = await aiService.generateBusinessOptimizations(
      business,
      recentReviews
    );

    // Update usage
    req.user.usage.businessAnalytics.used += 1;
    await req.user.save();

    res.json({
      message: 'Business optimization analysis completed',
      optimization,
      usageRemaining: req.user.usage.businessAnalytics.limit - req.user.usage.businessAnalytics.used
    });

  } catch (error) {
    console.error('Business optimization error:', error);
    res.status(500).json({ error: 'Failed to generate optimization recommendations' });
  }
});

// Generate Google Post content
router.post('/generate-post', [
  auth,
  body('businessId').isMongoId(),
  body('postType').isIn(['update', 'offer', 'event', 'product']),
  body('topic').optional().isString(),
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

    const { businessId, postType, topic, tone = 'professional' } = req.body;

    const business = await Business.findOne({
      _id: businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Generate post content using AI
    const postContent = await generateGooglePostContent(
      business,
      postType,
      topic,
      tone
    );

    res.json({
      message: 'Google Post content generated',
      post: postContent
    });

  } catch (error) {
    console.error('Generate post error:', error);
    res.status(500).json({ error: 'Failed to generate post content' });
  }
});

async function generateGooglePostContent(business, postType, topic, tone) {
  const aiService = require('../services/aiService');
  
  const prompt = `Generate a Google My Business post for ${business.name}.
  
Business Info:
- Name: ${business.name}
- Category: ${business.category || 'Local business'}
- Description: ${business.description || 'Not provided'}

Post Requirements:
- Type: ${postType}
- Topic: ${topic || 'General business update'}
- Tone: ${tone}
- Length: 150-300 characters
- Include relevant hashtags
- Call-to-action appropriate for ${postType}

Create engaging content that encourages customer interaction.`;

  try {
    const completion = await aiService.openai.chat.completions.create({
      model: "gpt-3.5-turbo",
      messages: [
        {
          role: "system",
          content: "You are a social media expert specializing in Google My Business posts. Create engaging, action-oriented content that drives customer engagement."
        },
        {
          role: "user",
          content: prompt
        }
      ],
      max_tokens: 200,
      temperature: 0.7
    });

    return {
      text: completion.choices[0].message.content.trim(),
      type: postType,
      generatedAt: new Date()
    };
  } catch (error) {
    throw new Error('Failed to generate post content');
  }
}

// Get AI usage statistics
router.get('/usage', auth, async (req, res) => {
  try {
    const user = req.user;
    
    const usage = {
      reviewResponses: {
        used: user.usage.reviewResponses.used,
        limit: user.usage.reviewResponses.limit,
        remaining: user.usage.reviewResponses.limit - user.usage.reviewResponses.used,
        percentage: Math.round((user.usage.reviewResponses.used / user.usage.reviewResponses.limit) * 100)
      },
      businessAnalytics: {
        used: user.usage.businessAnalytics.used,
        limit: user.usage.businessAnalytics.limit,
        remaining: user.usage.businessAnalytics.limit - user.usage.businessAnalytics.used,
        percentage: Math.round((user.usage.businessAnalytics.used / user.usage.businessAnalytics.limit) * 100)
      }
    };

    // Handle unlimited plans
    if (user.subscription.plan === 'enterprise') {
      usage.reviewResponses.limit = -1;
      usage.reviewResponses.remaining = -1;
      usage.reviewResponses.percentage = 0;
      usage.businessAnalytics.limit = -1;
      usage.businessAnalytics.remaining = -1;
      usage.businessAnalytics.percentage = 0;
    }

    res.json({
      usage,
      plan: user.subscription.plan,
      resetDate: getNextResetDate()
    });

  } catch (error) {
    console.error('Get AI usage error:', error);
    res.status(500).json({ error: 'Failed to get usage statistics' });
  }
});

function getNextResetDate() {
  const now = new Date();
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return nextMonth;
}

// Test AI connectivity
router.get('/test', auth, async (req, res) => {
  try {
    // Simple test to verify AI service is working
    const testResponse = await aiService.openai.chat.completions.create({
      model: "gpt-3.5-turbo",
      messages: [
        {
          role: "user",
          content: "Say 'AI service is working' if you can read this."
        }
      ],
      max_tokens: 10
    });

    res.json({
      status: 'OK',
      message: 'AI service is operational',
      testResponse: testResponse.choices[0].message.content,
      timestamp: new Date()
    });

  } catch (error) {
    console.error('AI test error:', error);
    res.status(500).json({ 
      status: 'ERROR',
      error: 'AI service not available',
      timestamp: new Date()
    });
  }
});

// Batch generate responses
router.post('/batch-generate', [
  auth,
  body('reviewIds').isArray().custom((value) => {
    if (value.length === 0 || value.length > 10) {
      throw new Error('Must provide 1-10 review IDs');
    }
    return true;
  }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const { reviewIds } = req.body;

    // Check usage limits
    if (req.user.usage.reviewResponses.used + reviewIds.length > req.user.usage.reviewResponses.limit) {
      return res.status(403).json({ 
        error: 'Insufficient usage remaining for batch operation' 
      });
    }

    // Get reviews
    const reviews = await Review.find({
      _id: { $in: reviewIds },
      userId: req.userId,
      'response.status': { $in: ['none', 'draft'] }
    }).populate('businessId');

    const results = [];

    for (const review of reviews) {
      try {
        const aiResponse = await aiService.generateReviewResponse(
          review,
          review.businessId,
          review.businessId.aiSettings
        );

        // Save as draft
        review.response = {
          text: aiResponse.text,
          isAiGenerated: true,
          aiPromptUsed: aiResponse.promptUsed,
          status: 'draft'
        };
        await review.save();

        results.push({
          reviewId: review._id,
          status: 'success',
          response: aiResponse.text
        });

      } catch (error) {
        results.push({
          reviewId: review._id,
          status: 'error',
          error: error.message
        });
      }
    }

    // Update usage
    const successCount = results.filter(r => r.status === 'success').length;
    req.user.usage.reviewResponses.used += successCount;
    await req.user.save();

    res.json({
      message: `Batch generation completed: ${successCount}/${reviewIds.length} successful`,
      results,
      usageUsed: successCount
    });

  } catch (error) {
    console.error('Batch generate error:', error);
    res.status(500).json({ error: 'Batch generation failed' });
  }
});

module.exports = router;