# The hosted tools function (connect.villagemetrics.com/mcp), built from the repository root:
#
#   docker buildx build --platform linux/arm64 -f hosted/Dockerfile .
#
# The image is the repository laid out as it is here: the tool core in src/ with the published
# package's own dependencies, and hosted/ with the function's. Nothing in it is published to npm.
FROM public.ecr.aws/lambda/nodejs:22

WORKDIR /var/task

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY hosted/package.json hosted/package-lock.json ./hosted/
RUN npm ci --omit=dev --ignore-scripts --prefix hosted

COPY src ./src
COPY hosted/src ./hosted/src

CMD [ "hosted/src/lambda.handler" ]
