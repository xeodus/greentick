#!/usr/bin/env bash
set -euo pipefail
set +x
: "${COINGECKO_API_KEY:?Export the key in this terminal}"

get_pool_data() {
  local response transport=0
  response=$(printf 'x-cg-pro-api-key: %s\n' "$COINGECKO_API_KEY" |
    curl --disable -sS --max-time 15 --header @- --write-out '\n%{http_code}' \
      "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/$1") || transport=$?
  http_status=${response##*$'\n'}
  body=${response%$'\n'*}
  [[ $transport == 0 && $http_status == 200 ]]
}

event_page() {
  local pool="$1" since="$2" expected="$3" filter="$4" response='null' problem=''
  if ! get_pool_data "$pool/liquidity_events?kind=remove&per_page=50$filter"; then
    problem='HTTP or transport failure'
  elif ! response=$(jq -ce 'select((.data | type) == "array" and (.meta | has("next_cursor")))' <<<"$body" 2>/dev/null); then
    response='null'
    problem='invalid events response'
  fi
  jq -cn --arg pool "$pool" --arg status "$http_status" --arg error "$problem" \
    --arg known "$expected" --arg since "$since" --arg filter "$filter" --argjson response "$response" '
    ($response.data // [] | map(.attributes)) as $raw |
    ($raw | map(select(.kind == "remove" and ((.volume_in_usd | tonumber?) // 0) >= 25000))) as $material |
    ($material | map(select(.block_timestamp >= $since))) as $eligible |
    {endpoint: "liquidity_events", pool: $pool, httpStatus: $status, serverVolumeFilter: ($filter != ""),
     error: (if $error == "" then null else $error end),
     rawRows: (if $response == null then null else ($raw | length) end),
     materialRows: ($material | length), postFilterRows: ($eligible | length),
     pagination: {pagesFetched: (if $response == null then 0 else 1 end),
       cursorRemaining: (if $response == null then null else $response.meta.next_cursor != null end)},
     knownSignatureRawMatches: ($raw | map(select(.tx_hash == $known)) | length),
     knownControlMatch: ($eligible | any(.tx_hash == $known and .block_number == 457611113 and
       .block_timestamp == "2026-10-16T10:53:26Z")),
     events: ($eligible[:8] | map({tx_hash, kind, block_number, block_timestamp, volume_in_usd}))}'
}

probe_direction() {
  local label="$1" source="$2" alternate="$3" mint="$4" bothCreated="$5"
  local candidates event from to sample http_status body
  [[ $bothCreated > ${recent_since:-$bothCreated} ]] || bothCreated=${recent_since:-$bothCreated}
  candidates=$(event_page "$source" "$bothCreated" "" "${6:-}")
  jq -c --arg label "$label" --arg alternate "$alternate" \
    '. + {label: $label, alternatePool: $alternate}' <<<"$candidates"
  while IFS= read -r event; do
    (( ${trade_budget:-8} > 0 )) || break
    trade_budget=$((${trade_budget:-8} - 1))
    if ! from=$(jq -r '.block_timestamp | fromdateiso8601' <<<"$event" 2>/dev/null); then
      jq -cn --argjson event "$event" '{error: "invalid withdrawal timestamp", event: $event}'
      continue
    fi
    to=$((from + 300))
    if ! get_pool_data "$alternate/trades/range?from=$from&to=$to&per_page=300"; then
      jq -cn --arg pool "$alternate" --arg status "$http_status" --argjson event "$event" \
        '{endpoint: "trades/range", pool: $pool, httpStatus: $status, error: "HTTP or transport failure", event: $event}'
      continue
    fi
    sample=$(jq -ec --arg mint "$mint" --argjson from "$from" --argjson to "$to" '
      select((.data | type) == "array" and (.meta | has("next_cursor"))) |
      {more: (.meta.next_cursor != null), rawRows: (.data | length), matches: [.data[].attributes |
        . as $trade | (.block_timestamp | fromdateiso8601) as $time |
        select($time > $from and $time <= $to and .is_anomalous == false and (.volume_in_usd | tonumber) > 0) |
        select(([$trade.from_token_address, $trade.to_token_address] | sort) ==
          ([$mint, "So11111111111111111111111111111111111111112"] | sort)) |
        {tx_hash, block_number, block_timestamp, volume_in_usd, from_token_address, to_token_address, is_anomalous}
      ]}' <<<"$body") || sample=null
    jq -cn --arg pool "$alternate" --arg status "$http_status" --argjson event "$event" --argjson sample "$sample" \
      '{endpoint: "trades/range", pool: $pool, httpStatus: $status, event: $event,
        error: (if $sample == null then "invalid trades response" else null end),
        rawRows: $sample.rawRows, postFilterRows: ($sample.matches | length),
        pagination: {pagesFetched: (if $sample == null then 0 else 1 end), cursorRemaining: $sample.more},
        trade: $sample.matches[0]}'
  done < <(jq -c '.events[]' <<<"$candidates")
}

if [[ ${1:-} == audit ]]; then
  irene=G9YxfMcZQiW7EmsU1Asxuomcm5iQrBDKpbozuTM2iwne
  signature=ya1EoX4PYj6vh3h5iVnqpXrs1K4tB2u1xsYadxU27kbKzGgfNihLgek1qSU68ws3o4VYsngpGFw4HNGqfbKaoVv
  baseline=$(event_page "$irene" "" "$signature" "")
  filtered=$(event_page "$irene" "" "$signature" "&volume_in_usd_greater_than=24999.99")
  printf '%s\n' "$baseline" "$filtered"
  for report in "$baseline" "$filtered"; do
    if ! jq -e '.httpStatus == "200" and .knownControlMatch' <<<"$report" >/dev/null; then
      printf '%s\n' '{"control":"failed","search":"skipped"}'
      exit 1
    fi
  done
  recent_since=$(jq -nr '(now - 90 * 86400 | floor | todateiso8601)')
  jq -cn --arg since "$recent_since" '{control:"passed", search:{triggerPools:4, pagesPerPool:1, tradeWindowBudget:8, since:$since}}'
fi

if [[ ${1:-} == twoz-filtered ]]; then
  recent_since=$(jq -nr '(now - 90 * 86400 | floor | todateiso8601)')
  probe_direction 2Z JCpiRDLFJxdEPsd1rb6Y1xqPRsxwgkdfXKuW53yZWA3P \
    DCALKkpdk4dHE6bg7t3LXniuZ7VyDx4U4v4wTJtoBa6J J6pQQ3FAcJQeWPPGppWRb4nM8jU3wLyYbRrLh7feMfvd \
    2026-09-22T20:21:28Z '&volume_in_usd_greater_than=24999.99'
  exit
fi

if [[ ${1:-} == expanded || ${1:-} == audit ]]; then
  vbc=6N7aaD1NdJoxXGKVAPdt2Ajbnz862e2dXFt426YPNaKb
  vbc_main=5r5zkexe2k6sbuZWTiACZ6HFu9xkpRLYwjSHTnSjifAy
  probe_direction VBC 84iehq71RbZSxUsaUTwKBDN2xK93GqK8x8hGDyZhugg2 "$vbc_main" "$vbc" 2026-10-13T12:42:47Z
  probe_direction VBC 8SX5vPwKw52VHTZQWAatYunpXismXybBgwagKxoPxsKz "$vbc_main" "$vbc" 2026-10-13T12:24:26Z
  probe_direction VBC 7n7NtvR326vDooS8aNCqYC6vv3AzodyJ2FoeP1PL2u6G "$vbc_main" "$vbc" 2026-10-13T12:43:31Z
  twoz=J6pQQ3FAcJQeWPPGppWRb4nM8jU3wLyYbRrLh7feMfvd
  probe_direction 2Z JCpiRDLFJxdEPsd1rb6Y1xqPRsxwgkdfXKuW53yZWA3P DCALKkpdk4dHE6bg7t3LXniuZ7VyDx4U4v4wTJtoBa6J "$twoz" 2026-09-22T20:21:28Z
  exit
fi

build_a=BT9ZKmryCEbjBz7shP1c9titEGF7L9UQKdSNkME8ERJF
build_b=AtFKRo6ja43LZJaLwUuCbVTkgLAnweh9kwGopnYMiUpp
build_mint=8Ne5fhU1B7RuBB6v3GhJ9ixuLUJYcRfP9MCEhCuNtsss
xfee_a=HbZ73YQ7UV3AQf2ZzhZrJYtzM937gJiCV2hFUmKxsKqz
xfee_b=SvTxgueAUTCnBuvvDmo9YDvb9EmUpkZvEA92oAddVyL
xfee_mint=96egraTCizRpzNx4WvMMhPJf7TKS7W5kUHeenmd1XfuN
probe_direction BUILD "$build_a" "$build_b" "$build_mint" 2026-09-24T18:17:09Z
probe_direction BUILD "$build_b" "$build_a" "$build_mint" 2026-09-24T18:17:09Z
probe_direction XFEE "$xfee_a" "$xfee_b" "$xfee_mint" 2026-10-28T09:11:40Z
probe_direction XFEE "$xfee_b" "$xfee_a" "$xfee_mint" 2026-10-28T09:11:40Z
