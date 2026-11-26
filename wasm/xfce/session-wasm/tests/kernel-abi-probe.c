#define _GNU_SOURCE
#include "vibeos-proc.h"
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/ioctl.h>
#define CHECK(x) do { if (!(x)) { fprintf(stderr,"FAIL line %d: %s errno=%d\n",__LINE__,#x,errno);return 1;} } while(0)
int main(void) {
  int v=vibeos_proc_available("/proc/self/cmdline","argv");
  printf("proc cmdline=%d\n",v); CHECK(v==1);
  CHECK(vibeos_proc_available("/proc/self/exe","path")==1);
  CHECK(vibeos_proc_available("/proc/meminfo","MemTotal")==0);
  errno=0; CHECK(setpriority(PRIO_PROCESS,0,0)==-1 && errno==ENOSYS);
  int m=posix_openpt(O_RDWR|O_NOCTTY); CHECK(m>=0);
  CHECK(grantpt(m)==0); CHECK(unlockpt(m)==0);
  char name[128]; CHECK(ptsname_r(m,name,sizeof(name))==0);
  int s=open(name,O_RDWR|O_NOCTTY); CHECK(s>=0);
  CHECK(write(m,"x\n",2)==2); char b[16]={0};
  CHECK(read(s,b,0)==0); CHECK(read(s,b,sizeof(b))==2);CHECK(!memcmp(b,"x\n",2));
  close(s);close(m);
  int f=open("/tmp/abi-probe-file",O_CREAT|O_TRUNC|O_RDWR,0600);CHECK(f>=0);
  CHECK(posix_fallocate(f,0,4096)==0); CHECK(fsync(f)==0);
  CHECK(lseek(f,0,SEEK_END)==4096);CHECK(lseek(f,0,SEEK_SET)==0);
  memset(b,1,sizeof(b)); CHECK(read(f,b,sizeof(b))==sizeof(b));
  for(size_t i=0;i<sizeof(b);i++)CHECK(b[i]==0);
  close(f);unlink("/tmp/abi-probe-file");
  puts("PASS C ABI procAvailable setpriority PTY zero-read fallocate fsync"); return 0;
}
