-- KEYS[1] = game:{id}
-- KEYS[2] = game:{id}:answers:{q}
-- KEYS[3] = game:{id}:scores
-- ARGV[1] = expectedQuestionIndex
-- ARGV[2] = multiplier (1000000)

local state = redis.call('HGET', KEYS[1], 'state')
local currentQ = redis.call('HGET', KEYS[1], 'questionIndex')

-- Idempotent guard: only transition once from 'question' for this exact index
if state ~= 'question' or currentQ ~= ARGV[1] then
  return 0
end

local multiplier = tonumber(ARGV[2])
local answers = redis.call('HGETALL', KEYS[2])

for i = 1, #answers, 2 do
  local playerId = answers[i]
  local raw = answers[i + 1]
  local opt, respMs, pts = string.match(raw, '^(%d+):(%d+):(%d+)$')
  local pointsNum = tonumber(pts) or 0
  local respNum = tonumber(respMs) or 0
  if pointsNum > 0 then
    local delta = (pointsNum * multiplier) - respNum
    redis.call('ZINCRBY', KEYS[3], delta, playerId)
  end
end

redis.call('HSET', KEYS[1], 'state', 'reveal')
return 1
