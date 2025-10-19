#!/bin/bash

# GMB AI Pro - Production Deployment Script

set -e

echo "🚀 Deploying GMB AI Pro to production..."

# Configuration
APP_NAME="gmb-ai-pro"
DOCKER_IMAGE="$APP_NAME:latest"
CONTAINER_NAME="$APP_NAME-app"

# Check if Docker is running
if ! docker info > /dev/null 2>&1; then
    echo "❌ Docker is not running. Please start Docker and try again."
    exit 1
fi

# Check if .env file exists
if [ ! -f .env ]; then
    echo "❌ .env file not found. Please create it from .env.example"
    exit 1
fi

echo "✅ Pre-deployment checks passed"

# Build the Docker image
echo "🏗️  Building Docker image..."
docker build -t $DOCKER_IMAGE .

echo "✅ Docker image built successfully"

# Stop existing containers
echo "🛑 Stopping existing containers..."
docker-compose down --remove-orphans || true

# Start services
echo "🚀 Starting services..."
docker-compose up -d

# Wait for services to be ready
echo "⏳ Waiting for services to start..."
sleep 30

# Health check
echo "🏥 Performing health check..."
MAX_ATTEMPTS=10
ATTEMPT=1

while [ $ATTEMPT -le $MAX_ATTEMPTS ]; do
    if curl -f http://localhost:3000/api/health > /dev/null 2>&1; then
        echo "✅ Application is healthy!"
        break
    else
        echo "⏳ Attempt $ATTEMPT/$MAX_ATTEMPTS - Waiting for application..."
        sleep 10
        ATTEMPT=$((ATTEMPT + 1))
    fi
done

if [ $ATTEMPT -gt $MAX_ATTEMPTS ]; then
    echo "❌ Health check failed. Checking logs..."
    docker-compose logs app
    exit 1
fi

# Show running containers
echo "📋 Running containers:"
docker-compose ps

# Show application logs
echo "📝 Recent application logs:"
docker-compose logs --tail=20 app

echo "🎉 Deployment completed successfully!"
echo "🌐 Application is running at: http://localhost:3000"
echo "📊 Monitoring available at: http://localhost:3001 (if enabled)"

# Cleanup old images (optional)
echo "🧹 Cleaning up old Docker images..."
docker image prune -f

echo "✅ Deployment script completed!"