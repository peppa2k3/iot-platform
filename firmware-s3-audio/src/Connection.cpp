#ifdef S3_ONLINE
#include <Preferences.h>
#include <DNSServer.h>
#include <WebServer.h>
#include "Connection.h"
#include "Broker.h"
namespace connection {
constexpr int SetupButton = 0;
constexpr char ConfigNamespace[] = "s3audio";
}
#include "../../firmware-common/Network.h"
#endif
