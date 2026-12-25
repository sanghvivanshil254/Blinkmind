-- KEYS[1] = game:{id}
-- KEYS[2] = game:{id}:answers:{q}
-- KEYS[3] = game:{id}:scores
-- KEYS[4] = game:{id}:streaks
-- KEYS[5] = game:{id}:players
-- ARGV[1] = expectedQuestionIndex
-- ARGV[2] = multiplier (1000000)

local state = redis.call('HGET', KEYS[1], 'state')
local currentQ = redis.call('HGET', KEYS[1], 'questionIndex')

-- Idempotent guard: only transition once from 'question' for this exact index
if state ~= 'question' or currentQ ~= ARGV[1] then
  return 0
end

local multiplier = tonumber(ARGV[2])
local players = redis.call('HKEYS', KEYS[5])

for i = 1, #players do
  local playerId = players[i]
  local raw = redis.call('HGET', KEYS[2], playerId)
  local scaledPts = 0
  local respNum = 0
  if raw then
    local opt, respMs, pts = string.match(raw, '^(%d+):(%d+):(%d+)$')
    scaledPts = tonumber(pts) or 0
    respNum = tonumber(respMs) or 0
  end
  if scaledPts > 0 then
    redis.call('HINCRBY', KEYS[4], playerId, 1)
    local delta = (scaledPts * multiplier) - respNum
    redis.call('ZINCRBY', KEYS[3], delta, playerId)
  else
    redis.call('HSET', KEYS[4], playerId, 0)
  end
end

redis.call('EXPIRE', KEYS[4], 86400)
redis.call('HSET', KEYS[1], 'state', 'reveal')
return 1
