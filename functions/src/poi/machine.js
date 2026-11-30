"use strict"
// The report lifecycle. Every status change goes through here; the functions refuse anything not listed. There is no transition that
// creates a wanted notice, and none that leads from a missing-person report to anything but the states below.
const { STATUS: S } = require("./constants")
const ACTIONS = Object.freeze({
  request_corrections: { from: [S.pending], to: S.corrections, by: "moderator" },
  respond_to_corrections: { from: [S.corrections], to: S.pending, by: "owner" },
  approve: { from: [S.pending], to: S.published, by: "moderator" },
  reject: { from: [S.pending, S.corrections], to: S.rejected, by: "moderator" },
  remove_unsafe: { from: [S.pending, S.corrections, S.published, S.resolutionRequested], to: S.rejected, by: "moderator" },
  withdraw: { from: [S.pending, S.corrections, S.published, S.resolutionRequested], to: S.withdrawn, by: "owner" },
  request_resolution: { from: [S.published], to: S.resolutionRequested, by: "owner" },
  resolve: { from: [S.published, S.resolutionRequested], to: S.resolved, by: "moderator" },
  decline_resolution: { from: [S.resolutionRequested], to: S.pending, by: "moderator" }, // back to review: nothing is republished without a moderator
  archive: { from: [S.resolved, S.withdrawn, S.rejected], to: S.expired, by: "moderator" },
  expire: { from: [S.published], to: S.expired, by: "system" },
})
const canTransition = (from, action) => !!ACTIONS[action] && ACTIONS[action].from.includes(from)
const isPublicStatus = (s) => s === S.published
module.exports = { ACTIONS, canTransition, isPublicStatus }
