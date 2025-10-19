const { google } = require('googleapis');
const axios = require('axios');
const winston = require('winston');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.json(),
  transports: [
    new winston.transports.File({ filename: 'logs/google-service.log' }),
    new winston.transports.Console()
  ]
});

class GoogleService {
  constructor() {
    this.oauth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI
    );

    this.mybusiness = google.mybusinessbusinessinformation('v1');
    this.places = google.places('v1');
  }

  getAuthUrl(userId) {
    const scopes = [
      'https://www.googleapis.com/auth/business.manage',
      'https://www.googleapis.com/auth/plus.business.manage',
      'profile',
      'email'
    ];

    return this.oauth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: scopes,
      state: userId, // Pass userId to identify user after callback
      prompt: 'consent' // Force consent to get refresh token
    });
  }

  async exchangeCodeForTokens(code) {
    try {
      const { tokens } = await this.oauth2Client.getAccessToken(code);
      return tokens;
    } catch (error) {
      logger.error('Token exchange failed', { error: error.message });
      throw new Error('Failed to exchange authorization code for tokens');
    }
  }

  async refreshAccessToken(refreshToken) {
    try {
      this.oauth2Client.setCredentials({ refresh_token: refreshToken });
      const { credentials } = await this.oauth2Client.refreshAccessToken();
      return credentials;
    } catch (error) {
      logger.error('Token refresh failed', { error: error.message });
      throw new Error('Failed to refresh access token');
    }
  }

  async getBusinessAccounts(accessToken) {
    try {
      this.oauth2Client.setCredentials({ access_token: accessToken });
      
      const response = await this.mybusiness.accounts.list({
        auth: this.oauth2Client
      });

      return response.data.accounts || [];
    } catch (error) {
      logger.error('Failed to fetch business accounts', { error: error.message });
      throw new Error('Failed to fetch business accounts');
    }
  }

  async getBusinessLocations(accountId, accessToken) {
    try {
      this.oauth2Client.setCredentials({ access_token: accessToken });
      
      const response = await this.mybusiness.accounts.locations.list({
        parent: `accounts/${accountId}`,
        auth: this.oauth2Client
      });

      return response.data.locations || [];
    } catch (error) {
      logger.error('Failed to fetch business locations', { 
        error: error.message, 
        accountId 
      });
      throw new Error('Failed to fetch business locations');
    }
  }

  async getLocationReviews(locationName, accessToken) {
    try {
      this.oauth2Client.setCredentials({ access_token: accessToken });
      
      // Use the Business API to get reviews
      const response = await axios.get(
        `https://mybusiness.googleapis.com/v4/${locationName}/reviews`,
        {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          params: {
            pageSize: 50,
            orderBy: 'updateTime desc'
          }
        }
      );

      return response.data.reviews || [];
    } catch (error) {
      logger.error('Failed to fetch location reviews', { 
        error: error.message, 
        locationName 
      });
      
      // Fallback to Places API if Business API fails
      return this.getReviewsFromPlacesAPI(locationName, accessToken);
    }
  }

  async getReviewsFromPlacesAPI(placeId, accessToken) {
    try {
      // Extract place ID if locationName is provided
      const cleanPlaceId = placeId.includes('/') ? 
        placeId.split('/').pop() : placeId;

      const response = await axios.get(
        'https://maps.googleapis.com/maps/api/place/details/json',
        {
          params: {
            place_id: cleanPlaceId,
            fields: 'reviews,rating,user_ratings_total',
            key: process.env.GOOGLE_MAPS_API_KEY
          }
        }
      );

      if (response.data.status === 'OK') {
        return response.data.result.reviews || [];
      } else {
        throw new Error(`Places API error: ${response.data.status}`);
      }
    } catch (error) {
      logger.error('Places API fallback failed', { error: error.message });
      return [];
    }
  }

  async postReviewResponse(locationName, reviewId, responseText, accessToken) {
    try {
      this.oauth2Client.setCredentials({ access_token: accessToken });
      
      const response = await axios.post(
        `https://mybusiness.googleapis.com/v4/${locationName}/reviews/${reviewId}:reply`,
        {
          comment: responseText
        },
        {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          }
        }
      );

      logger.info('Review response posted successfully', {
        locationName,
        reviewId,
        responseLength: responseText.length
      });

      return response.data;
    } catch (error) {
      logger.error('Failed to post review response', {
        error: error.message,
        locationName,
        reviewId
      });
      throw new Error(`Failed to post review response: ${error.message}`);
    }
  }

  async getBusinessInsights(locationName, accessToken, timeRange = 'NINETY_DAYS') {
    try {
      this.oauth2Client.setCredentials({ access_token: accessToken });
      
      const response = await axios.post(
        `https://mybusiness.googleapis.com/v4/${locationName}:reportInsights`,
        {
          locationNames: [locationName],
          basicRequest: {
            metricRequests: [
              { metric: 'QUERIES_DIRECT' },
              { metric: 'QUERIES_INDIRECT' },
              { metric: 'VIEWS_MAPS' },
              { metric: 'VIEWS_SEARCH' },
              { metric: 'ACTIONS_WEBSITE' },
              { metric: 'ACTIONS_PHONE' },
              { metric: 'ACTIONS_DRIVING_DIRECTIONS' }
            ],
            timeRange: {
              startTime: this.getTimeRangeStart(timeRange),
              endTime: new Date().toISOString()
            }
          }
        },
        {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          }
        }
      );

      return this.processInsightsData(response.data);
    } catch (error) {
      logger.error('Failed to fetch business insights', {
        error: error.message,
        locationName
      });
      
      // Return empty insights instead of throwing
      return {
        totalViews: 0,
        searchViews: 0,
        mapViews: 0,
        websiteClicks: 0,
        phoneCallClicks: 0,
        directionClicks: 0,
        directSearches: 0,
        indirectSearches: 0
      };
    }
  }

  getTimeRangeStart(timeRange) {
    const now = new Date();
    const days = {
      'SEVEN_DAYS': 7,
      'THIRTY_DAYS': 30,
      'NINETY_DAYS': 90,
      'ONE_YEAR': 365
    };
    
    const daysToSubtract = days[timeRange] || 90;
    const startDate = new Date(now.getTime() - (daysToSubtract * 24 * 60 * 60 * 1000));
    return startDate.toISOString();
  }

  processInsightsData(insightsData) {
    const metrics = insightsData.locationMetrics?.[0]?.metricValues || [];
    
    const getMetricValue = (metricName) => {
      const metric = metrics.find(m => m.metric === metricName);
      return metric ? parseInt(metric.totalValue?.value || 0) : 0;
    };

    return {
      totalViews: getMetricValue('VIEWS_MAPS') + getMetricValue('VIEWS_SEARCH'),
      searchViews: getMetricValue('VIEWS_SEARCH'),
      mapViews: getMetricValue('VIEWS_MAPS'),
      websiteClicks: getMetricValue('ACTIONS_WEBSITE'),
      phoneCallClicks: getMetricValue('ACTIONS_PHONE'),
      directionClicks: getMetricValue('ACTIONS_DRIVING_DIRECTIONS'),
      directSearches: getMetricValue('QUERIES_DIRECT'),
      indirectSearches: getMetricValue('QUERIES_INDIRECT')
    };
  }

  async createGooglePost(locationName, postData, accessToken) {
    try {
      this.oauth2Client.setCredentials({ access_token: accessToken });
      
      const response = await axios.post(
        `https://mybusiness.googleapis.com/v4/${locationName}/localPosts`,
        postData,
        {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          }
        }
      );

      logger.info('Google post created successfully', {
        locationName,
        postType: postData.topicType
      });

      return response.data;
    } catch (error) {
      logger.error('Failed to create Google post', {
        error: error.message,
        locationName
      });
      throw new Error(`Failed to create Google post: ${error.message}`);
    }
  }

  async updateBusinessInfo(locationName, businessData, accessToken) {
    try {
      this.oauth2Client.setCredentials({ access_token: accessToken });
      
      const response = await axios.patch(
        `https://mybusiness.googleapis.com/v4/${locationName}`,
        businessData,
        {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          }
        }
      );

      logger.info('Business info updated successfully', { locationName });
      return response.data;
    } catch (error) {
      logger.error('Failed to update business info', {
        error: error.message,
        locationName
      });
      throw new Error(`Failed to update business info: ${error.message}`);
    }
  }

  // Utility method to validate access token
  async validateAccessToken(accessToken) {
    try {
      const response = await axios.get(
        'https://www.googleapis.com/oauth2/v1/tokeninfo',
        {
          params: { access_token: accessToken }
        }
      );
      return response.status === 200;
    } catch (error) {
      return false;
    }
  }

  // Search for businesses (using the existing scraper functionality)
  async searchBusinesses(keywords, location, apiKey) {
    try {
      const query = `${keywords.join(' ')} in ${location}`;
      const response = await axios.get(
        'https://maps.googleapis.com/maps/api/place/textsearch/json',
        {
          params: {
            query: query,
            key: apiKey || process.env.GOOGLE_MAPS_API_KEY
          }
        }
      );

      if (response.data.status === 'OK') {
        return response.data.results.map(place => ({
          placeId: place.place_id,
          name: place.name,
          address: place.formatted_address,
          rating: place.rating,
          totalReviews: place.user_ratings_total,
          businessStatus: place.business_status,
          types: place.types,
          priceLevel: place.price_level,
          photos: place.photos?.map(photo => ({
            reference: photo.photo_reference,
            width: photo.width,
            height: photo.height
          })) || []
        }));
      } else {
        throw new Error(`Places search failed: ${response.data.status}`);
      }
    } catch (error) {
      logger.error('Business search failed', { error: error.message });
      throw error;
    }
  }
}

module.exports = new GoogleService();