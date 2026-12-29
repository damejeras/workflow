CREATE TABLE inbox (
  session TEXT NOT NULL REFERENCES orchestrators,
  objective INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('blocked','integrated','satisfied')),
  detail TEXT NOT NULL,
  PRIMARY KEY (session, objective)
);

-- Old notices had no question reference. Seed each current question once,
-- even if its identifier was previously injected or the follower joined late.
INSERT INTO inbox
SELECT session, objective, 'blocked', json_extract(body, '$.intervention.ref')
FROM subscriptions JOIN objectives ON objectives.id = objective
WHERE json_extract(body, '$.intervention.ref') IS NOT NULL;

INSERT INTO inbox
SELECT session, events.objective, kind, coalesce(accounts.text, 'Legacy completion; account already acknowledged')
FROM events LEFT JOIN accounts USING (objective)
WHERE injected = 0 AND kind != 'blocked';
