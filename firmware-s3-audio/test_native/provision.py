import hashlib
import os
from pathlib import Path
import ssl
import sys
import threading
import pty
import tty
import serial

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import setup_device as api

def reject(f):
    try:
        f()
    except (ValueError, RuntimeError):
        return
    raise AssertionError("Unexpected success")

der=ssl.create_default_context().get_ca_certs(binary_form=True)[0]
pem=ssl.DER_cert_to_PEM_cert(der)
fp=hashlib.sha256(der).digest().hex(':').upper()
assert api.checked_ca(pem,fp)==pem
reject(lambda:api.checked_ca(pem,"00"*32))
reject(lambda:api.checked_ca(pem+pem,fp))
reject(lambda:api.checked_ca("PRIVATE KEY",fp))
def pack(device="esp32-s3-01",wifi="test-wifi",ssid="Nhà 2.4G"):
    return api.frame(device,"a"*64,"0"*24,ssid,wifi,pem)
for name in ["aa","iot-provisioner","backend","A123","x"*33,"esp/+/a","-abc"]:
    reject(lambda:pack(name))
reject(lambda:pack(wifi="123"))
reject(lambda:pack(ssid="ô"*17))
packet=pack()
assert len(packet)==12+478+len(pem)+1

# Emulate a UART and check the wizard waits for an explicit device handshake.
master,slave=pty.openpty()
tty.setraw(slave)
with serial.Serial(os.ttyname(slave),115200,timeout=.2) as port:
    request=[]
    def device():
        assert os.read(master,1)==b'@'
        os.write(master,b'ROM boot\r\nS3CFG3 READY\r\n')
        data=b''
        while len(data)<len(packet):
            data+=os.read(master,256)
        request.append(data)
        os.write(master,b'S3CFG3 SAVED\n')
    t=threading.Thread(target=device, daemon=True)
    t.start()
    api.transfer(port,packet)
    t.join(1)
    assert request==[packet]
os.close(master)
os.close(slave)
class Wrong:
    sent=b''
    def reset_input_buffer(self): pass
    def write(self,b): self.sent+=b
    def readline(self): return b"S3CFG3 FAILED"
wrong=Wrong()
reject(lambda:api.transfer(wrong,packet))
assert wrong.sent==b'@'
print('PASS CA fingerprint, bad input, serial handshake, USB frame',file=sys.stderr)
sys.stdout.buffer.write(packet)
