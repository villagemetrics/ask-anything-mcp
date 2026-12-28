#!/usr/bin/env bash
set -euo pipefail

repository="$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/$IMAGE_NAME"
candidate=$(aws ecr batch-get-image --repository-name "$IMAGE_NAME" --image-ids "imageTag=$COMMIT_HASH" --output json)
digest=$(jq -er '.images[0].imageId.imageDigest' <<<"$candidate")
deployed=$(aws lambda get-function --function-name vm-hosted-tools --output json |
  jq -er 'select(.Configuration.LastUpdateStatus == "Successful") | .Code.ResolvedImageUri')
if [[ "$deployed" != "$repository@$digest" ]]; then
  echo "Lambda does not run the candidate digest. Leaving active unchanged." >&2
  exit 1
fi

active_digest() {
  aws ecr batch-get-image --repository-name "$IMAGE_NAME" --image-ids imageTag=active --output json |
    jq -er 'if .failures[0].failureCode == "ImageNotFound" then "missing" else .images[0].imageId.imageDigest end'
}
current=$(active_digest)
if [[ "$current" != "$digest" ]]; then
  manifest=$(jq -er '.images[0].imageManifest' <<<"$candidate")
  aws ecr put-image --repository-name "$IMAGE_NAME" --image-tag active \
    --image-digest "$digest" --image-manifest "$manifest" >/dev/null
  test "$(active_digest)" = "$digest"
fi
