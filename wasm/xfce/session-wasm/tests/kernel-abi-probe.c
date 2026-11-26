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
#include <sys/wait.h>
#include <emscripten/emscripten.h>
#define CHECK(x) do { if (!(x)) { fprintf(stderr,"FAIL line %d: %s errno=%d\n",__LINE__,#x,errno);return 1;} } while(0)
int main(int argc,char **argv) {
  if(argc>1 && !strcmp(argv[1],"child")){
    CHECK(getpriority(PRIO_PROCESS,0)==5);
    double end=emscripten_get_now()+130; while(emscripten_get_now()<end){}
    for(int i=0;i<100;i++)CHECK(vibeos_proc_available("/proc/self/stat","nice")==1);
    return 0;
  }
  int v=vibeos_proc_available("/proc/self/cmdline","argv");
  printf("proc cmdline=%d\n",v); CHECK(v==1);
  CHECK(vibeos_proc_available("/proc/self/exe","path")==1);
  CHECK(vibeos_proc_available("/proc/meminfo","MemTotal")==0);
  CHECK(getpriority(PRIO_PROCESS,0)==0);
  CHECK(vibeos_proc_available("/proc/self/stat","nice")==1);
  CHECK(vibeos_proc_available("/proc/self/stat","vsize")==1);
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
  double until=emscripten_get_now()+150;
  while(emscripten_get_now()<until){}
  for(int i=0;i<200;i++)CHECK(vibeos_proc_available("/proc/self/stat","nice")==1);
  CHECK(setpriority(PRIO_PROCESS,0,5)==0);
  CHECK(getpriority(PRIO_PROCESS,0)==5);
  char *child_argv[]={"/bin/abi-probe","child",NULL};
  pid_t child=vibeos_proc_spawn(child_argv[0],child_argv,NULL,"/tmp",0,-1,-1);
  CHECK(child>0); int status; CHECK(waitpid(child,&status,0)==child && WIFEXITED(status) && WEXITSTATUS(status)==0);
  errno=0; CHECK(setpriority(PRIO_PROCESS,0,0)==-1 && errno==EACCES);
  errno=0; CHECK(getpriority(PRIO_PROCESS,999999)==-1 && errno==ESRCH);
  FILE *stat=fopen("/proc/self/stat","r"); CHECK(stat);
  char line[4096]; CHECK(fgets(line,sizeof(line),stat)); fclose(stat);
  char *tail=strrchr(line,')'); CHECK(tail);
  char *save=NULL,*tok=strtok_r(tail+2," ",&save);
  long long fields[24]={0};
  for(int i=3;tok && i<=23;i++,tok=strtok_r(NULL," ",&save))fields[i]=atoll(tok);
  CHECK(fields[14]>=10 && fields[16]>=10);
  CHECK(fields[18]==25 && fields[19]==5 && fields[20]>=2 && fields[22]>=0 && fields[23]>0);
  printf("PROC utime=%lld stime=%lld cutime=%lld cstime=%lld priority=%lld nice=%lld threads=%lld start=%lld vsize=%lld\n",fields[14],fields[15],fields[16],fields[17],fields[18],fields[19],fields[20],fields[22],fields[23]);
  puts("PASS C ABI procAvailable setpriority PTY zero-read fallocate fsync"); return 0;
}
