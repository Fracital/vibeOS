/* Integer oracle for Linux kernel/sched/loadavg.c calc_load and
 * fs/proc/loadavg.c formatting. No browser or synthetic scheduler data. */
#include <stdint.h>
#include <stdio.h>
#include <inttypes.h>
#define FSHIFT 11
#define FIXED_1 (1UL<<FSHIFT)
static uint64_t calc_load(uint64_t load,uint64_t exp,uint64_t active)
{
	uint64_t newload;
	newload=load*exp+active*(FIXED_1-exp);
	if(active>=load)newload+=FIXED_1-1;
	return newload/FIXED_1;
}
int main(void)
{
	uint64_t active,loads[3]={0,0,0},exp[3]={1884,2014,2037};
	while(scanf("%" SCNu64,&active)==1){
		for(unsigned i=0;i<3;i++){
			loads[i]=calc_load(loads[i],exp[i],active*FIXED_1);
			uint64_t rounded=loads[i]+FIXED_1/200;
			printf("%" PRIu64 ":%" PRIu64 ".%02" PRIu64 "%c",loads[i],rounded/FIXED_1,((rounded%FIXED_1)*100)/FIXED_1,i==2?'\n':' ');
		}
	}
}
