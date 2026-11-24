'use strict'

const express = require('express')
const {
  MAX_RAW_BODY_BYTES,
  createSepayLiveWebhookHandler,
  createSepayTestWebhookHandler,
} = require('../services/sepayWebhookService')

function createSepayWebhookRoutes({ db, mode, isTestMode, isGuardVerified, env = process.env }) {
  const router = express.Router()
  router.post('/', express.raw({ type: 'application/json', limit: MAX_RAW_BODY_BYTES }),
    (mode === 'live' ? createSepayLiveWebhookHandler : createSepayTestWebhookHandler)({ db, isTestMode, isGuardVerified, env }))
  return router
}

function createSepayTestWebhookRoutes(options) {
  return createSepayWebhookRoutes({ ...options, mode: 'test' })
}

function createSepayLiveWebhookRoutes(options) {
  return createSepayWebhookRoutes({ ...options, mode: 'live' })
}

module.exports = { createSepayLiveWebhookRoutes, createSepayTestWebhookRoutes, createSepayWebhookRoutes }
