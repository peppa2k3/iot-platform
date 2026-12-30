#include "Broker.h"
#include <Arduino.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>

// Inject the v3 broker and target before compiling shared connectivity.
#include "../../firmware-common/Network.h"
