FROM --platform=$BUILDPLATFORM eclipse-temurin:25-jdk AS build
WORKDIR /app
COPY .mvn .mvn
COPY mvnw pom.xml ./
COPY src src
RUN ./mvnw -B -q package -DskipTests

FROM eclipse-temurin:25-jre
WORKDIR /app
ADD --chmod=644 https://dtdg.co/latest-java-tracer dd-java-agent.jar
COPY --from=build /app/target/*.jar app.jar
ENV DD_SERVICE=ddreceiver
EXPOSE 8080
USER 1000
ENTRYPOINT ["java", "-javaagent:/app/dd-java-agent.jar", "-jar", "app.jar"]
