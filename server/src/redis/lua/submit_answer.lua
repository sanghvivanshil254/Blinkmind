-- KEYS[1] = game:{id}
-- KEYS[2] = game:{id}:answers:{q}
-- KEYS[3] = game:{id}:streaks
-- ARGV[1] = playerId
-- ARGV[2] = expectedQuestionIndex
-- ARGV[3] = chosenOption
-- ARGV[4] = correctOption
-- ARGV[5] = durationMs (10000)

local state = redis.call('HGET', KEYS[1], 'state')
if state ~= 'question' then
  return {'invalid', ''}
end

local currentQ = redis.call('HGET', KEYS[1], 'questionIndex')
if currentQ ~= ARGV[2] then
  return {'invalid', ''}
end

local startTime = tonumber(redis.call('HGET', KEYS[1], 'startTime'))
local deadline = tonumber(redis.call('HGET', KEYS[1], 'deadline'))
if not startTime or not deadline then
  return {'invalid', ''}
end

local t = redis.call('TIME')
local nowMs = (tonumber(t[1]) * 1000) + math.floor(tonumber(t[2]) / 1000)

if nowMs < startTime then
  return {'invalid', ''}
end

-- Check duplicate before deadline so lost acks return the saved choice
local existing = redis.call('HGET', KEYS[2], ARGV[1])
if existing then
  local existingOpt = string.match(existing, '^(%d+):')
  return {'duplicate', existingOpt or ''}
end

if nowMs >= deadline then
  return {'late', ''}
end

local durationMs = tonumber(ARGV[5])
local responseMs = math.max(0, math.min(durationMs, nowMs - startTime))
local timeLeftMs = math.max(0, math.min(durationMs, deadline - nowMs))
local scaledPoints = 0
if ARGV[3] == ARGV[4] then
  local prevStreak = tonumber(redis.call('HGET', KEYS[3], ARGV[1]) or '0') or 0
  local streakBonus = (prevStreak >= 1) and 1 or 0
  scaledPoints = math.floor((7 + 2 * (timeLeftMs / durationMs) + streakBonus) * 100 + 0.5)
end

-- Format: option:responseMs:scaledPoints
local value = ARGV[3] .. ':' .. tostring(responseMs) .. ':' .. tostring(scaledPoints)
local inserted = redis.call('HSETNX', KEYS[2], ARGV[1], value)
if inserted == 0 then
  local saved = redis.call('HGET', KEYS[2], ARGV[1])
  local savedOpt = saved and string.match(saved, '^(%d+):') or ''
  return {'duplicate', savedOpt}
end
redis.call('EXPIRE', KEYS[2], 86400)

local count = redis.call('HLEN', KEYS[2])
return {'accepted', tostring(count)}
