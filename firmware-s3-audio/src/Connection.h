#pragma once
#ifdef S3_ONLINE
namespace connection {
void begin();
bool command(char key);
} // namespace connection
#endif
