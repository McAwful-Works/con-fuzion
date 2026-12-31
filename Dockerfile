# The one deployable: the Spring Boot jar with the PWA inside it (D-003), on a Java 25 JRE.
#
#   docker build -t confuzion .
#
# Base images are pinned by digest. To move one, take the new digest from
# `docker buildx imagetools inspect <image>:<tag>`.

# Node is only copied into the build stage, because bootJar runs `npm ci` and `npm run build` in frontend/.
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS node

FROM eclipse-temurin:25-jdk@sha256:a3004be8af9de358fb952d3535a3c3475d16d32430b9dff29f91a6fb8f9c8677 AS build
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm

WORKDIR /src/backend
# Build and lock files first, so a source change reuses the `npm ci` layer.
COPY backend/gradlew backend/settings.gradle backend/build.gradle ./
COPY backend/gradle gradle
COPY frontend/package.json frontend/package-lock.json ../frontend/
# A Windows checkout can give the wrapper script CRLF line endings, which break its shebang.
RUN sed -i 's/\r$//' gradlew
RUN --mount=type=cache,target=/root/.gradle ./gradlew frontendInstall --no-daemon --console=plain

COPY backend/config config
COPY backend/src src
COPY frontend ../frontend
RUN --mount=type=cache,target=/root/.gradle ./gradlew bootJar --no-daemon --console=plain

FROM eclipse-temurin:25-jre@sha256:daac5882d913911e9e6a8636545b89fa774963a97a2f18f57825d288246ff15a
# Ubuntu's security updates reach the base image later than they reach Ubuntu, so every build installs them (owner,
# 2026-12-30, D-016). Two builds of one commit can therefore hold different system packages. That is accepted, because
# prod deploys the image digest that staging tested. A build for release must not reuse a cached copy of this layer
# (`docker build --no-cache`). The base image's `pebble` (Canonical's service manager, which nothing here runs) is
# deleted, because its Go standard library has known holes. `--error-on=any` makes a failed download fail the build,
# instead of installing no updates and passing.
RUN apt-get update --error-on=any \
	&& DEBIAN_FRONTEND=noninteractive apt-get upgrade --yes --no-install-recommends \
	&& rm -rf /var/lib/apt/lists/* /usr/bin/pebble
RUN groupadd --system --gid 10001 app \
	&& useradd --system --uid 10001 --gid app --no-create-home --shell /usr/sbin/nologin app
WORKDIR /app
# logback.xml also writes rolling files under ./logs. That is the only directory here the app can write to.
RUN install -d -o app -g app logs
COPY --from=build /src/backend/build/libs/*.jar app.jar
USER 10001:10001
EXPOSE 8080
# The image has no curl or wget, so bash makes the request itself. ECS ignores this instruction: the task definition
# declares its own health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
	CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8080 && printf 'GET /api/actuator/health HTTP/1.0\\r\\n\\r\\n' >&3 && read -r status <&3 && [[ $status == *' 200 '* ]]"]
# 75% of the task's memory for the heap (the default is 25%), leaving the rest for metaspace, threads and buffers.
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "app.jar"]
