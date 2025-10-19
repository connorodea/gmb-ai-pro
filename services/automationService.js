const cron = require('cron');
const winston = require('winston');

const Review = require('../models/Review');
const Business = require('../models/Business');
const User = require('../models/User');
const googleService = require('./googleService');
const aiService = require('./aiService');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.json(),
  transports: [
    new winston.transports.File({ filename: 'logs/automation.log' }),
    new winston.transports.Console()
  ]
});

class AutomationService {
  constructor() {
    this.jobs = new Map();
    this.initializeJobs();
  }

  initializeJobs() {
    // Monitor for new reviews every 10 minutes
    this.scheduleJob('reviewMonitoring', '*/10 * * * *', this.monitorReviews.bind(this));
    
    // Process automated responses every 5 minutes
    this.scheduleJob('autoResponses', '*/5 * * * *', this.processAutoResponses.bind(this));
    
    // Daily business analytics update at 2 AM
    this.scheduleJob('dailyAnalytics', '0 2 * * *', this.updateBusinessAnalytics.bind(this));
    
    // Weekly user reports on Sundays at 9 AM
    this.scheduleJob('weeklyReports', '0 9 * * 0', this.sendWeeklyReports.bind(this));

    logger.info('Automation jobs initialized');
  }

  scheduleJob(name, cronTime, task) {
    const job = new cron.CronJob(cronTime, async () => {
      try {
        logger.info(`Starting job: ${name}`);
        await task();
        logger.info(`Completed job: ${name}`);
      } catch (error) {
        logger.error(`Job ${name} failed:`, error);
      }
    });

    this.jobs.set(name, job);
    job.start();
    logger.info(`Scheduled job: ${name} with cron: ${cronTime}`);
  }

  async monitorReviews() {
    try {
      // Get all active businesses with Google auth
      const businesses = await Business.find({
        'monitoring.isActive': true
      }).populate('userId');

      for (const business of businesses) {
        await this.checkBusinessForNewReviews(business);
      }

      logger.info(`Monitored ${businesses.length} businesses for new reviews`);
    } catch (error) {
      logger.error('Review monitoring failed:', error);
    }
  }

  async checkBusinessForNewReviews(business) {
    try {
      const user = business.userId;
      
      if (!user.googleAuth?.accessToken) {
        logger.warn(`No Google auth for business ${business.name} (${business._id})`);
        return;
      }

      // Check if access token needs refresh
      let accessToken = user.googleAuth.accessToken;
      if (user.googleAuth.expiryDate && new Date() > user.googleAuth.expiryDate) {
        try {
          const newTokens = await googleService.refreshAccessToken(user.googleAuth.refreshToken);
          accessToken = newTokens.access_token;
          
          // Update user tokens
          user.googleAuth.accessToken = accessToken;
          user.googleAuth.expiryDate = new Date(newTokens.expiry_date);
          await user.save();
        } catch (refreshError) {
          logger.error(`Token refresh failed for user ${user._id}:`, refreshError);
          return;
        }
      }

      // Get reviews from Google
      const locationName = business.gmbData.locationId || business.googlePlaceId;
      const googleReviews = await googleService.getLocationReviews(locationName, accessToken);

      for (const googleReview of googleReviews) {
        await this.processGoogleReview(googleReview, business, user);
      }

      // Update last checked time
      business.monitoring.lastChecked = new Date();
      await business.save();

    } catch (error) {
      logger.error(`Failed to check reviews for business ${business._id}:`, error);
    }
  }

  async processGoogleReview(googleReview, business, user) {
    try {
      // Check if review already exists
      const existingReview = await Review.findOne({
        googleReviewId: googleReview.reviewId || googleReview.name
      });

      if (existingReview) {
        return; // Review already processed
      }

      // Create new review record
      const reviewData = {
        businessId: business._id,
        userId: user._id,
        googleReviewId: googleReview.reviewId || googleReview.name,
        reviewer: {
          name: googleReview.reviewer?.displayName || 'Anonymous',
          profilePhotoUrl: googleReview.reviewer?.profilePhotoUrl,
          isAnonymous: !googleReview.reviewer?.displayName
        },
        rating: googleReview.starRating?.value || 0,
        text: googleReview.comment || '',
        publishedTime: new Date(googleReview.createTime || googleReview.updateTime)
      };

      // Analyze sentiment with AI
      const analysis = await aiService.analyzeReviewSentiment(
        reviewData.text, 
        reviewData.rating
      );
      reviewData.analysis = analysis;

      // Check if should auto-respond
      const shouldAutoRespond = this.shouldAutoRespond(reviewData, business, user);
      if (shouldAutoRespond) {
        reviewData.automation = {
          shouldAutoRespond: true,
          autoRespondScheduledFor: new Date(Date.now() + (business.aiSettings.responseDelayMinutes || 30) * 60 * 1000)
        };
      }

      const review = new Review(reviewData);
      await review.save();

      // Send notification if enabled
      if (user.settings.notifications.newReviews) {
        await this.sendNewReviewNotification(review, business, user);
      }

      logger.info(`New review processed for business ${business.name}: ${reviewData.rating} stars`);

    } catch (error) {
      logger.error('Failed to process Google review:', error);
    }
  }

  shouldAutoRespond(reviewData, business, user) {
    // Check if auto-respond is enabled
    if (!business.aiSettings.autoRespondEnabled || !user.settings.autoRespond) {
      return false;
    }

    // Check if rating is below threshold
    if (reviewData.rating > (business.aiSettings.onlyRespondToRatingBelow || 5)) {
      return false;
    }

    // Check usage limits
    if (!user.canUseFeature('reviewResponses')) {
      return false;
    }

    return true;
  }

  async processAutoResponses() {
    try {
      // Get reviews that need auto-response
      const reviewsToRespond = await Review.getNeedingAutoResponse();

      for (const review of reviewsToRespond) {
        await this.generateAndPostResponse(review);
      }

      logger.info(`Processed ${reviewsToRespond.length} auto-responses`);
    } catch (error) {
      logger.error('Auto-response processing failed:', error);
    }
  }

  async generateAndPostResponse(review) {
    try {
      const business = review.businessId;
      const user = review.userId;

      // Check usage limits again
      if (!user.canUseFeature('reviewResponses')) {
        review.automation.processingError = 'Usage limit exceeded';
        review.automation.isProcessed = true;
        await review.save();
        return;
      }

      // Generate AI response
      const aiResponse = await aiService.generateReviewResponse(
        review, 
        business, 
        business.aiSettings
      );

      // Post response to Google
      const accessToken = user.googleAuth.accessToken;
      await googleService.postReviewResponse(
        business.gmbData.locationId || business.googlePlaceId,
        review.googleReviewId,
        aiResponse.text,
        accessToken
      );

      // Update review record
      review.response = {
        text: aiResponse.text,
        publishedTime: new Date(),
        isAiGenerated: true,
        aiPromptUsed: aiResponse.promptUsed,
        status: 'published'
      };
      review.automation.isProcessed = true;
      await review.save();

      // Update user usage
      user.usage.reviewResponses.used += 1;
      await user.save();

      // Update business performance metrics
      business.performance.totalAutoResponses += 1;
      await business.save();

      logger.info(`Auto-response posted for review ${review._id}`);

    } catch (error) {
      logger.error(`Failed to generate/post response for review ${review._id}:`, error);
      
      // Mark as failed
      review.response.status = 'failed';
      review.response.errorMessage = error.message;
      review.response.attempts = (review.response.attempts || 0) + 1;
      review.response.lastAttempt = new Date();
      
      // Stop trying after 3 attempts
      if (review.response.attempts >= 3) {
        review.automation.isProcessed = true;
        review.automation.processingError = 'Max attempts reached';
      }
      
      await review.save();
    }
  }

  async updateBusinessAnalytics() {
    try {
      const businesses = await Business.find({ isActive: true }).populate('userId');

      for (const business of businesses) {
        await this.updateSingleBusinessAnalytics(business);
      }

      logger.info(`Updated analytics for ${businesses.length} businesses`);
    } catch (error) {
      logger.error('Business analytics update failed:', error);
    }
  }

  async updateSingleBusinessAnalytics(business) {
    try {
      const user = business.userId;
      
      if (!user.googleAuth?.accessToken) {
        return;
      }

      // Get insights from Google
      const insights = await googleService.getBusinessInsights(
        business.gmbData.locationId || business.googlePlaceId,
        user.googleAuth.accessToken
      );

      // Get review statistics
      const reviewStats = await this.calculateReviewStats(business._id);

      // Update analytics
      business.analytics = {
        ...business.analytics,
        ...insights,
        ...reviewStats,
        lastUpdated: new Date()
      };

      await business.save();

    } catch (error) {
      logger.error(`Failed to update analytics for business ${business._id}:`, error);
    }
  }

  async calculateReviewStats(businessId) {
    const pipeline = [
      { $match: { businessId } },
      {
        $group: {
          _id: null,
          totalReviews: { $sum: 1 },
          averageRating: { $avg: '$rating' },
          responsesGenerated: { 
            $sum: { $cond: [{ $eq: ['$response.isAiGenerated', true] }, 1, 0] }
          },
          responseRate: {
            $avg: { $cond: [{ $ne: ['$response.status', 'none'] }, 1, 0] }
          }
        }
      }
    ];

    const stats = await Review.aggregate(pipeline);
    
    if (stats.length === 0) {
      return {
        totalReviews: 0,
        averageRating: 0,
        responseRate: 0
      };
    }

    return {
      totalReviews: stats[0].totalReviews,
      averageRating: Math.round(stats[0].averageRating * 10) / 10,
      responseRate: Math.round(stats[0].responseRate * 100)
    };
  }

  async sendWeeklyReports() {
    try {
      const users = await User.find({
        'settings.notifications.monthlyReport': true,
        'subscription.status': 'active'
      });

      for (const user of users) {
        await this.generateWeeklyReport(user);
      }

      logger.info(`Sent weekly reports to ${users.length} users`);
    } catch (error) {
      logger.error('Weekly reports failed:', error);
    }
  }

  async generateWeeklyReport(user) {
    try {
      const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      
      // Get user's businesses
      const businesses = await Business.find({ userId: user._id, isActive: true });
      
      // Get reviews from last week
      const weeklyReviews = await Review.find({
        userId: user._id,
        createdAt: { $gte: oneWeekAgo }
      });

      const reportData = {
        user,
        businesses,
        weeklyReviews,
        totalNewReviews: weeklyReviews.length,
        averageRating: weeklyReviews.length > 0 
          ? weeklyReviews.reduce((sum, r) => sum + r.rating, 0) / weeklyReviews.length 
          : 0,
        responsesGenerated: weeklyReviews.filter(r => r.response.isAiGenerated).length
      };

      // TODO: Send email report
      logger.info(`Generated weekly report for user ${user.email}`);

    } catch (error) {
      logger.error(`Failed to generate weekly report for user ${user._id}:`, error);
    }
  }

  async sendNewReviewNotification(review, business, user) {
    try {
      // TODO: Implement email/SMS notifications
      logger.info(`New review notification for ${user.email}: ${review.rating} stars on ${business.name}`);
    } catch (error) {
      logger.error('Failed to send new review notification:', error);
    }
  }

  // Manual trigger methods for testing
  async triggerReviewMonitoring() {
    await this.monitorReviews();
  }

  async triggerAutoResponses() {
    await this.processAutoResponses();
  }

  async triggerAnalyticsUpdate() {
    await this.updateBusinessAnalytics();
  }

  // Stop all jobs
  stop() {
    this.jobs.forEach((job, name) => {
      job.stop();
      logger.info(`Stopped job: ${name}`);
    });
    this.jobs.clear();
  }
}

module.exports = new AutomationService();