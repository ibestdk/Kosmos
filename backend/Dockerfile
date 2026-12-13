FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY Kosmos.Api.csproj ./
RUN dotnet restore
COPY . ./
ARG VERSION=0.13.0
RUN dotnet publish --configuration Release --no-restore -p:Version=$VERSION -o /out

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
RUN mkdir -p /var/lib/kosmos/keys && chown app:app /var/lib/kosmos/keys
COPY --from=build /out ./
USER app
ENV ASPNETCORE_HTTP_PORTS=8080
EXPOSE 8080
ENTRYPOINT ["dotnet", "Kosmos.Api.dll"]
